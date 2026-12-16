// Modern Go deterministic rules engine.
// Invariants: no DOM / network / Math.random; (state, action) => MoveResult;
// input state is never mutated.

import {
  computeTerritory,
  findGroups,
  footprint3x3,
  hashGround,
  inBounds,
  isJammed,
  neighbors,
  type LayerGrid,
} from './board';
import {
  ASYMMETRIC_MAX_TURNS,
  COST,
  JAM_DURATION,
  LAYER_CYBER,
  LAYER_GROUND,
  LAYER_ORBITAL,
  NODE_INCOME,
  NODE_SURROUND_THRESHOLD,
  NUM_LAYERS,
  ORBITAL_TTL,
  STARTING_RESOURCES,
  DEFAULT_BOARD_SIZE,
  asymmetricControlTarget,
  cornerStarPoints,
  defaultResourceNodes,
} from './constants';
import type {
  Faction,
  GameAction,
  GameEvent,
  GameMode,
  GameState,
  Layer,
  MoveError,
  MoveResult,
  Player,
  PlayerView,
  ScoreResult,
  Stone,
} from './types';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

export function opponent(p: Player): Player {
  return p === 'BLACK' ? 'WHITE' : 'BLACK';
}

export function factionOf(state: Pick<GameState, 'mode'>, p: Player): Faction {
  if (state.mode === 'SYMMETRIC') return 'NEAR_PEER';
  return p === 'BLACK' ? 'SUPERPOWER' : 'INSURGENT';
}

function emptyGrid(size: number): (Stone | null)[][][] {
  return Array.from({ length: NUM_LAYERS }, () =>
    Array.from({ length: size }, () => new Array<Stone | null>(size).fill(null)),
  );
}

/** Deep clone (stones are plain objects; no shared references survive). */
export function cloneState(s: GameState): GameState {
  return {
    ...s,
    resources: { ...s.resources },
    prisoners: { ...s.prisoners },
    grid: s.grid.map((layer) => layer.map((row) => row.map((c) => (c ? { ...c } : null)))),
    resourceNodes: s.resourceNodes.map((p) => ({ ...p })),
    positionHashes: [...s.positionHashes],
  };
}

function makeStone(owner: Player, layer: Layer, x: number, y: number, turn: number, cloaked: boolean): Stone {
  return {
    id: `${owner[0]}${layer}-${turn}-${x}-${y}`,
    owner,
    layer,
    visibility: cloaked ? 'CLOAKED' : 'PUBLIC',
    jammedTurnsRemaining: 0,
    ttl: layer === LAYER_ORBITAL ? ORBITAL_TTL : null,
    placedAtTurn: turn,
  };
}

/** True if (x, y) on Layer 0 lies inside any 3x3 projection of `owner`'s Orbital units. */
export function isInOrbitalZone(state: GameState, owner: Player, x: number, y: number): boolean {
  const orbital = state.grid[LAYER_ORBITAL];
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const ox = x + dx;
      const oy = y + dy;
      if (!inBounds(state.boardSize, ox, oy)) continue;
      const s = orbital[oy][ox];
      if (s && s.owner === owner) return true;
    }
  }
  return false;
}

/**
 * Dynamic action cost for the active player. Depends only on public information
 * (enemy Orbitals are public; adjacency is checked against the player's own stones).
 */
export function computeCost(state: GameState, player: Player, action: Extract<GameAction, { type: 'PLACE_STONE' }>): number {
  const insurgent = factionOf(state, player) === 'INSURGENT';
  if (action.layer === LAYER_ORBITAL) return COST.ORBITAL;
  if (action.layer === LAYER_CYBER) return COST.CYBER;
  if (action.cloaked) return insurgent ? COST.CLOAKED_INSURGENT : COST.CLOAKED;

  let cost: number = COST.GROUND;
  if (!insurgent && isInOrbitalZone(state, opponent(player), action.x, action.y)) {
    const ground = state.grid[LAYER_GROUND];
    const hasCover = neighbors(state.boardSize, action.x, action.y).some(
      (n) => ground[n.y][n.x]?.owner === player,
    );
    if (!hasCover) cost += COST.ORBITAL_SURCHARGE;
  }
  return cost;
}

function invalid(state: GameState, error: MoveError): MoveResult {
  return { valid: false, error, nextState: state, events: [] };
}

function reveal(state: GameState, x: number, y: number, events: GameEvent[], cause: string): void {
  const s = state.grid[LAYER_GROUND][y][x];
  if (s && s.visibility === 'CLOAKED') {
    s.visibility = 'PUBLIC';
    events.push({ type: 'STEALTH_REVEALED', payload: { x, y, owner: s.owner, cause } });
  }
}

// ---------------------------------------------------------------------------
// Initial state
// ---------------------------------------------------------------------------

export interface InitOptions {
  boardSize?: number;
  maxTurns?: number | null;
  resources?: Partial<Record<Player, number>>;
}

export function createInitialState(mode: GameMode = 'SYMMETRIC', opts: InitOptions = {}): GameState {
  const boardSize = opts.boardSize ?? DEFAULT_BOARD_SIZE;
  if (!Number.isInteger(boardSize) || boardSize < 5) throw new Error('boardSize must be an integer >= 5');
  const grid = emptyGrid(boardSize);

  if (mode === 'ASYMMETRIC') {
    for (const p of cornerStarPoints(boardSize)) {
      grid[LAYER_GROUND][p.y][p.x] = { ...makeStone('BLACK', LAYER_GROUND, p.x, p.y, 0, false), id: `init-B0-${p.x}-${p.y}` };
    }
    const c = Math.floor(boardSize / 2);
    grid[LAYER_ORBITAL][c][c] = { ...makeStone('BLACK', LAYER_ORBITAL, c, c, 0, false), id: `init-B1-${c}-${c}` };
  }

  const base = STARTING_RESOURCES[mode];
  return {
    boardSize,
    mode,
    turn: 1,
    maxTurns: opts.maxTurns !== undefined ? opts.maxTurns : mode === 'ASYMMETRIC' ? ASYMMETRIC_MAX_TURNS : null,
    activePlayer: 'BLACK',
    consecutivePasses: 0,
    resources: { BLACK: opts.resources?.BLACK ?? base.BLACK, WHITE: opts.resources?.WHITE ?? base.WHITE },
    prisoners: { BLACK: 0, WHITE: 0 },
    grid,
    resourceNodes: defaultResourceNodes(boardSize),
    positionHashes: [hashGround(grid[LAYER_GROUND])],
    isGameOver: false,
    winner: null,
  };
}

// ---------------------------------------------------------------------------
// applyAction pipeline (HANDOFF.md §4)
// ---------------------------------------------------------------------------

export function applyAction(state: GameState, action: GameAction): MoveResult {
  // 1. Pre-validation
  if (state.isGameOver) return invalid(state, 'GAME_OVER');
  const me = state.activePlayer;
  const them = opponent(me);

  if (action.type === 'PASS') {
    const next = cloneState(state);
    const events: GameEvent[] = [{ type: 'PASS', payload: { player: me, turn: state.turn } }];
    next.consecutivePasses += 1;
    endTurn(next, events);
    return { valid: true, nextState: next, events };
  }

  const { layer, x, y } = action;
  const cloaked = action.cloaked === true;
  if (layer !== 0 && layer !== 1 && layer !== 2) return invalid(state, 'INVALID_LAYER');
  if (!inBounds(state.boardSize, x, y)) return invalid(state, 'OUT_OF_BOUNDS');
  if (cloaked && layer !== LAYER_GROUND) return invalid(state, 'INVALID_CLOAK_LAYER');

  const occupant = state.grid[layer][y][x];
  if (occupant) {
    // Only an enemy CLOAKED ground stone is "apparently empty" (→ bump in step 3).
    const bumpable = layer === LAYER_GROUND && occupant.visibility === 'CLOAKED' && occupant.owner === them;
    if (!bumpable) return invalid(state, 'OCCUPIED');
  }

  // 2. Cost & affordability
  if (cloaked && isInOrbitalZone(state, them, x, y)) return invalid(state, 'CLOAK_DENIED_BY_ORBITAL');
  const cost = computeCost(state, me, action);
  if (state.resources[me] < cost) return invalid(state, 'INSUFFICIENT_RESOURCES');

  // 3. Fog-of-war collision ("bump"): abort, refund (never deducted), reveal, lose tempo.
  if (occupant) {
    const next = cloneState(state);
    const events: GameEvent[] = [];
    reveal(next, x, y, events, 'BUMP');
    next.consecutivePasses = 0;
    endTurn(next, events);
    return { valid: true, nextState: next, events };
  }

  // 4. Placement & layer effects
  const next = cloneState(state);
  const events: GameEvent[] = [];
  next.resources[me] -= cost;
  const stone = makeStone(me, layer, x, y, state.turn, cloaked);
  next.grid[layer][y][x] = stone;
  // A cloaked placement is private to its owner.
  events.push({
    type: 'PLACED',
    payload: { x, y, layer, owner: me, cloaked, cost },
    ...(cloaked ? { privateTo: me } : {}),
  });

  if (layer === LAYER_ORBITAL) {
    for (const p of footprint3x3(next.boardSize, x, y)) {
      const s = next.grid[LAYER_GROUND][p.y][p.x];
      if (s && s.owner === them) reveal(next, p.x, p.y, events, 'ORBITAL');
    }
  } else if (layer === LAYER_CYBER) {
    const targets = [{ x, y }, ...neighbors(next.boardSize, x, y)];
    for (const p of targets) {
      const s = next.grid[LAYER_GROUND][p.y][p.x];
      if (s && s.owner === them) {
        s.jammedTurnsRemaining = JAM_DURATION;
        events.push({
          type: 'JAMMED',
          payload: { x: p.x, y: p.y, owner: them, turns: JAM_DURATION },
          // Jamming a still-hidden stone must not reveal it to the jammer.
          ...(s.visibility === 'CLOAKED' ? { privateTo: them } : {}),
        });
      }
    }
    next.grid[LAYER_CYBER][y][x] = null; // single-use pulse
  }

  // 5. Group & liberty resolution (Layer 0)
  const ground = next.grid[LAYER_GROUND];
  const captured = captureDead(next, them, events);
  next.prisoners[me] += captured;

  const selfDead = findGroups(ground).some((g) => g.owner === me && g.liberties.length === 0);
  if (selfDead) return invalid(state, 'SUICIDE_MOVE');

  // 6. Positional superko (only placements that change Layer 0 can repeat a position)
  if (layer === LAYER_GROUND || captured > 0) {
    const h = hashGround(ground);
    if (next.positionHashes.includes(h)) return invalid(state, 'SUPERKO_VIOLATION');
    next.positionHashes.push(h);
  }

  next.consecutivePasses = 0;

  // 7. End-of-turn maintenance
  endTurn(next, events);
  return { valid: true, nextState: next, events };
}

/** Remove all `victim` groups with zero liberties. Mutates `state`. Returns stones removed. */
function captureDead(state: GameState, victim: Player, events: GameEvent[]): number {
  const ground = state.grid[LAYER_GROUND];
  const dead = findGroups(ground).filter((g) => g.owner === victim && g.liberties.length === 0);
  if (!dead.length) return 0;
  let count = 0;
  const removed: { x: number; y: number }[] = [];
  for (const g of dead) {
    for (const p of g.stones) {
      ground[p.y][p.x] = null;
      removed.push(p);
      count++;
    }
  }
  events.push({ type: 'CAPTURED', payload: { owner: victim, stones: removed, count } });
  // Reveal the victim's CLOAKED stones orthogonal to any captured stone.
  for (const p of removed) {
    for (const n of neighbors(state.boardSize, p.x, p.y)) {
      const s = ground[n.y][n.x];
      if (s && s.owner === victim) reveal(state, n.x, n.y, events, 'ADJACENT_CAPTURE');
    }
  }
  return count;
}

/**
 * Shared end-of-turn step for every turn-ending action (placement, bump, pass).
 * Mutates `state`.
 */
function endTurn(state: GameState, events: GameEvent[]): void {
  const me = state.activePlayer;
  const them = opponent(me);
  const size = state.boardSize;
  const ground = state.grid[LAYER_GROUND];
  const orbital = state.grid[LAYER_ORBITAL];

  // Jamming decays on the opponent's stones (lasts through their next full turn).
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const s = ground[y][x];
      if (s && s.owner === them && s.jammedTurnsRemaining > 0) s.jammedTurnsRemaining -= 1;
    }
  }

  // Orbital fuel burns on the active player's units.
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const s = orbital[y][x];
      if (s && s.owner === me && s.ttl !== null) {
        s.ttl -= 1;
        if (s.ttl <= 0) {
          orbital[y][x] = null;
          events.push({ type: 'ORBITAL_EXPIRED', payload: { x, y, owner: me } });
        }
      }
    }
  }

  // Resource node income.
  const income = countControlledNodes(state, me) * NODE_INCOME;
  if (income > 0) {
    state.resources[me] += income;
    events.push({ type: 'NODE_INCOME', payload: { player: me, amount: income } });
  }

  state.turn += 1;
  state.activePlayer = them;
  checkGameOver(state, events);
}

/** Whether `player` controls one resource node (occupies it unjammed, or holds 3+ of its 4 sides). */
function controlsNode(state: Pick<GameState, 'grid' | 'boardSize'>, node: { x: number; y: number }, player: Player): boolean {
  const ground = state.grid[LAYER_GROUND];
  const onNode = ground[node.y][node.x];
  if (onNode) return onNode.owner === player && !isJammed(onNode);
  const held = neighbors(state.boardSize, node.x, node.y).filter((p) => {
    const s = ground[p.y][p.x];
    return s !== null && s.owner === player && !isJammed(s);
  }).length;
  return held >= NODE_SURROUND_THRESHOLD;
}

/** Number of resource nodes `player` currently controls. */
export function countControlledNodes(state: GameState, player: Player): number {
  return state.resourceNodes.filter((n) => controlsNode(state, n, player)).length;
}

/** Controller of each resource node (same order as `state.resourceNodes`), or null. */
export function nodeControllers(state: Pick<GameState, 'grid' | 'boardSize' | 'resourceNodes'>): (Player | null)[] {
  return state.resourceNodes.map((n) =>
    controlsNode(state, n, 'BLACK') ? 'BLACK' : controlsNode(state, n, 'WHITE') ? 'WHITE' : null,
  );
}

function checkGameOver(state: GameState, events: GameEvent[]): void {
  const doublePass = state.consecutivePasses >= 2;
  const turnsPlayed = state.turn - 1;
  const outOfTurns = state.maxTurns !== null && turnsPlayed >= state.maxTurns;
  if (!doublePass && !outOfTurns) return;

  const score = calculateScore(state);
  let winner: Player | 'DRAW';
  if (state.mode === 'ASYMMETRIC') {
    winner = score.control.BLACK >= asymmetricControlTarget(state.boardSize) ? 'BLACK' : 'WHITE';
  } else {
    winner = score.BLACK.total > score.WHITE.total ? 'BLACK' : score.WHITE.total > score.BLACK.total ? 'WHITE' : 'DRAW';
  }
  state.isGameOver = true;
  state.winner = winner;
  events.push({
    type: 'GAME_OVER',
    payload: { winner, reason: doublePass ? 'DOUBLE_PASS' : 'TURN_LIMIT', score },
  });
}

// ---------------------------------------------------------------------------
// Scoring
// ---------------------------------------------------------------------------

/**
 * Score = Unjammed Territory + Alive Stones (area scoring) + Prisoners.
 * All Layer 0 stones on the board (including CLOAKED) count as alive; there is
 * no dead-stone negotiation phase. Uses full (server-side) state.
 */
export function calculateScore(state: GameState): ScoreResult {
  const ground: LayerGrid = state.grid[LAYER_GROUND];
  const territory = computeTerritory(ground);
  const stones: Record<Player, number> = { BLACK: 0, WHITE: 0 };
  for (const row of ground) for (const s of row) if (s) stones[s.owner]++;
  const mk = (p: Player) => ({
    territory: territory[p],
    stones: stones[p],
    prisoners: state.prisoners[p],
    total: territory[p] + stones[p] + state.prisoners[p],
  });
  return {
    BLACK: mk('BLACK'),
    WHITE: mk('WHITE'),
    control: { BLACK: territory.BLACK + stones.BLACK, WHITE: territory.WHITE + stones.WHITE },
  };
}

// ---------------------------------------------------------------------------
// Information hiding (server-authoritative sanitization boundary)
// ---------------------------------------------------------------------------

/**
 * Produce the view `viewer` is allowed to see. Opponent CLOAKED stones become
 * `null`; superko history is stripped (it encodes hidden stones). Returns a
 * fresh deep copy — never a reference into server state.
 */
export function sanitizeStateForPlayer(state: GameState, viewer: Player): PlayerView {
  const c = cloneState(state);
  const ground = c.grid[LAYER_GROUND];
  for (let y = 0; y < c.boardSize; y++) {
    for (let x = 0; x < c.boardSize; x++) {
      const s = ground[y][x];
      if (s && s.owner !== viewer && s.visibility === 'CLOAKED') ground[y][x] = null;
    }
  }
  return { ...c, positionHashes: [], viewer };
}

/** Drop events that would leak hidden information to `viewer`. */
export function sanitizeEventsForPlayer(events: GameEvent[], viewer: Player): GameEvent[] {
  return events.filter((e) => e.privateTo === undefined || e.privateTo === viewer);
}
