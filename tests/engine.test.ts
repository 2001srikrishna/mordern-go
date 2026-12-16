import { describe, expect, it } from 'vitest';
import { groupAt, hashGround } from '../src/engine/board';
import {
  applyAction,
  calculateScore,
  computeCost,
  createInitialState,
  sanitizeEventsForPlayer,
  sanitizeStateForPlayer,
} from '../src/engine/engine';
import type { GameAction, GameState, Layer, MoveResult, Player } from '../src/engine/types';

// ---------------------------------------------------------------------------
// Test helpers
// (engine tsconfig has no DOM/Node libs, so no structuredClone; state is plain JSON data)
const deepCopy = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
// ---------------------------------------------------------------------------

type Seed = [Player, number, number, { layer?: Layer; cloaked?: boolean; jam?: number }?];

/** Place stones directly (test setup only) and reset superko history to the seeded position. */
function seed(state: GameState, stones: Seed[]): GameState {
  const s = deepCopy(state);
  for (const [owner, x, y, o = {}] of stones) {
    const layer = o.layer ?? 0;
    s.grid[layer][y][x] = {
      id: `seed-${owner}-${layer}-${x}-${y}`,
      owner,
      layer,
      visibility: o.cloaked ? 'CLOAKED' : 'PUBLIC',
      jammedTurnsRemaining: o.jam ?? 0,
      ttl: layer === 1 ? 8 : null,
      placedAtTurn: 0,
    };
  }
  s.positionHashes = [hashGround(s.grid[0])];
  return s;
}

const ground = (x: number, y: number, cloaked = false): GameAction => ({ type: 'PLACE_STONE', layer: 0, x, y, cloaked });
const orbital = (x: number, y: number): GameAction => ({ type: 'PLACE_STONE', layer: 1, x, y });
const cyber = (x: number, y: number): GameAction => ({ type: 'PLACE_STONE', layer: 2, x, y });
const PASS: GameAction = { type: 'PASS' };

/** Apply an action and assert it was accepted. */
function play(state: GameState, action: GameAction): MoveResult {
  const r = applyAction(state, action);
  expect(r.error, `unexpected error for ${JSON.stringify(action)}`).toBeUndefined();
  expect(r.valid).toBe(true);
  return r;
}

function playAll(state: GameState, actions: GameAction[]): GameState {
  return actions.reduce((s, a) => play(s, a).nextState, state);
}

const at = (s: GameState, x: number, y: number, layer: Layer = 0) => s.grid[layer][y][x];
const incomeOf = (r: MoveResult) =>
  r.events.filter((e) => e.type === 'NODE_INCOME').reduce((n, e) => n + (e.payload.amount as number), 0);

// ---------------------------------------------------------------------------
// Mandatory test 1: Standard capture & snapback
// ---------------------------------------------------------------------------

describe('1. Standard capture & snapback', () => {
  it('captures a single stone by filling its 4 liberties, exactly like classic Go', () => {
    let s = seed(createInitialState(), [['WHITE', 5, 5]]);
    s = playAll(s, [ground(4, 5), PASS, ground(6, 5), PASS, ground(5, 4), PASS]);
    expect(at(s, 5, 5)).not.toBeNull();

    const r = play(s, ground(5, 6));
    expect(at(r.nextState, 5, 5)).toBeNull();
    expect(r.nextState.prisoners.BLACK).toBe(1);
    expect(r.events).toContainEqual(
      expect.objectContaining({ type: 'CAPTURED', payload: expect.objectContaining({ owner: 'WHITE', count: 1 }) }),
    );
  });

  it('captures a multi-stone group sharing liberties', () => {
    let s = seed(createInitialState(), [
      ['WHITE', 0, 0],
      ['WHITE', 1, 0],
      ['BLACK', 2, 0],
      ['BLACK', 0, 1],
    ]);
    const r = play(s, ground(1, 1));
    expect(at(r.nextState, 0, 0)).toBeNull();
    expect(at(r.nextState, 1, 0)).toBeNull();
    expect(r.nextState.prisoners.BLACK).toBe(2);
  });

  it('handles snapback: throw-in is captured, then the capturing group is recaptured', () => {
    //    0 1 2 3
    // 0  . . W B
    // 1  W W W B
    // 2  B B B B
    let s = seed(createInitialState(), [
      ['WHITE', 2, 0], ['WHITE', 0, 1], ['WHITE', 1, 1], ['WHITE', 2, 1],
      ['BLACK', 3, 0], ['BLACK', 3, 1],
      ['BLACK', 0, 2], ['BLACK', 1, 2], ['BLACK', 2, 2], ['BLACK', 3, 2],
    ]);

    // Black throws in at (1,0) — self-atari, legal.
    s = play(s, ground(1, 0)).nextState;
    // White captures the throw-in at (0,0).
    const w = play(s, ground(0, 0));
    expect(at(w.nextState, 1, 0)).toBeNull();
    expect(w.nextState.prisoners.WHITE).toBe(1);
    // Black snaps back at (1,0), capturing all 5 white stones.
    const b = play(w.nextState, ground(1, 0));
    expect(b.nextState.prisoners.BLACK).toBe(5);
    for (const [x, y] of [[0, 0], [2, 0], [0, 1], [1, 1], [2, 1]]) expect(at(b.nextState, x, y)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Mandatory test 2: Cyber jamming cut
// ---------------------------------------------------------------------------

describe('2. Cyber jamming cut', () => {
  //    0 1 2 3 4 5
  // 0  B B B B B .     5-stone Black chain on the top edge
  // 1  . W W W W .     liberties: (0,1) and (5,0)
  const chainSetup = () =>
    seed(createInitialState(), [
      ['BLACK', 0, 0], ['BLACK', 1, 0], ['BLACK', 2, 0], ['BLACK', 3, 0], ['BLACK', 4, 0],
      ['WHITE', 1, 1], ['WHITE', 2, 1], ['WHITE', 3, 1], ['WHITE', 4, 1],
    ]);

  it('jamming the middle bridge stone isolates it with 0 liberties, captures it and splits the chain', () => {
    let s = play(chainSetup(), PASS).nextState; // White to move
    const before = groupAt(s.grid[0], 2, 0)!;
    expect(before.stones).toHaveLength(5);
    expect(before.liberties).toHaveLength(2);

    // Pulse at (2,1): hits (2,1)W [own, ignored], (1,1)W, (3,1)W, (2,2) empty, (2,0)B.
    const r = play(s, cyber(2, 1));
    s = r.nextState;

    expect(r.events.filter((e) => e.type === 'JAMMED')).toHaveLength(1);
    expect(at(s, 2, 0)).toBeNull(); // bridge captured
    expect(s.prisoners.WHITE).toBe(1);
    expect(s.resources.WHITE).toBe(97); // cyber cost 3
    expect(at(s, 2, 1, 2)).toBeNull(); // pulse consumed

    const left = groupAt(s.grid[0], 0, 0)!;
    const right = groupAt(s.grid[0], 4, 0)!;
    expect(left.stones).toHaveLength(2);
    expect(right.stones).toHaveLength(2);
    expect(left.liberties.map((p) => `${p.x},${p.y}`).sort()).toEqual(['0,1', '2,0']);
    expect(right.liberties.map((p) => `${p.x},${p.y}`).sort()).toEqual(['2,0', '5,0']);
  });

  it('a jammed stone that survives severs connectivity until the jam expires', () => {
    // Black chain (5..7, 5) with open liberties; jam the middle one.
    let s = seed(createInitialState(), [['BLACK', 5, 5], ['BLACK', 6, 5], ['BLACK', 7, 5]]);
    s = play(s, PASS).nextState;
    s = play(s, cyber(6, 4)).nextState; // hits (6,5) only
    expect(at(s, 6, 5)!.jammedTurnsRemaining).toBe(1); // 2, decayed once at end of White's turn
    expect(groupAt(s.grid[0], 5, 5)!.stones).toHaveLength(1);
    expect(groupAt(s.grid[0], 6, 5)!.stones).toHaveLength(1);

    s = play(s, ground(0, 12)).nextState; // Black's turn: still jammed throughout
    expect(at(s, 6, 5)!.jammedTurnsRemaining).toBe(1);
    s = play(s, ground(12, 12)).nextState; // end of White's next turn → 0
    expect(at(s, 6, 5)!.jammedTurnsRemaining).toBe(0);
    expect(groupAt(s.grid[0], 5, 5)!.stones).toHaveLength(3);
  });

  it('jammed stones do not count toward resource-node control', () => {
    // Black surrounds node (3,3) on 3 sides; White jams one of them.
    let s = seed(createInitialState(), [['BLACK', 2, 3], ['BLACK', 4, 3], ['BLACK', 3, 2]]);
    s = play(s, PASS).nextState;
    s = play(s, cyber(4, 4)).nextState; // hits (4,3)
    const r = play(s, ground(12, 0));
    expect(incomeOf(r)).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Mandatory test 3: Stealth bump
// ---------------------------------------------------------------------------

describe('3. Stealth bump', () => {
  it('aborts the placement, refunds, reveals the cloaked stone and passes the turn', () => {
    let s = createInitialState();
    s = play(s, ground(4, 4, true)).nextState; // Black cloaked
    expect(s.resources.BLACK).toBe(98);
    expect(at(s, 4, 4)!.visibility).toBe('CLOAKED');
    expect(sanitizeStateForPlayer(s, 'WHITE').grid[0][4][4]).toBeNull();

    const r = play(s, ground(4, 4)); // White walks into it
    const n = r.nextState;
    expect(n.resources.WHITE).toBe(100);
    expect(at(n, 4, 4)!.owner).toBe('BLACK');
    expect(at(n, 4, 4)!.visibility).toBe('PUBLIC');
    expect(n.activePlayer).toBe('BLACK');
    expect(n.turn).toBe(s.turn + 1);
    expect(r.events).toContainEqual({
      type: 'STEALTH_REVEALED',
      payload: { x: 4, y: 4, owner: 'BLACK', cause: 'BUMP' },
    });
    expect(sanitizeStateForPlayer(n, 'WHITE').grid[0][4][4]).not.toBeNull();
  });

  it('a cloaked placement attempt also bumps', () => {
    let s = play(createInitialState(), ground(4, 4, true)).nextState;
    const r = play(s, ground(4, 4, true));
    expect(r.nextState.resources.WHITE).toBe(100);
    expect(at(r.nextState, 4, 4)!.visibility).toBe('PUBLIC');
  });

  it('placing on your own cloaked stone is OCCUPIED, not a bump', () => {
    let s = playAll(createInitialState(), [ground(4, 4, true), PASS]);
    const r = applyAction(s, ground(4, 4));
    expect(r).toMatchObject({ valid: false, error: 'OCCUPIED' });
  });
});

// ---------------------------------------------------------------------------
// Mandatory test 4: Orbital reveal & surcharge
// ---------------------------------------------------------------------------

describe('4. Orbital reveal & surcharge', () => {
  it('reveals cloaked stones in its 3x3 zone and surcharges enemy ground placements', () => {
    let s = createInitialState();
    s = play(s, ground(0, 12)).nextState; // Black elsewhere
    s = play(s, ground(6, 6, true)).nextState; // White cloaked at (6,6)
    expect(sanitizeStateForPlayer(s, 'BLACK').grid[0][6][6]).toBeNull();

    const o = play(s, orbital(5, 5)); // Black orbital
    s = o.nextState;
    expect(s.resources.BLACK).toBe(100 - 1 - 3);
    expect(at(s, 6, 6)!.visibility).toBe('PUBLIC');
    expect(o.events).toContainEqual(
      expect.objectContaining({ type: 'STEALTH_REVEALED', payload: expect.objectContaining({ x: 6, y: 6, owner: 'WHITE' }) }),
    );

    expect(computeCost(s, 'WHITE', { type: 'PLACE_STONE', layer: 0, x: 4, y: 5 })).toBe(2);
    const before = s.resources.WHITE;
    const r = play(s, ground(4, 5));
    expect(r.events.find((e) => e.type === 'PLACED')!.payload.cost).toBe(2);
    expect(r.nextState.resources.WHITE).toBe(before - 2 + incomeOf(r));
  });

  it('waives the surcharge with an orthogonal friendly stone (local AA cover)', () => {
    let s = seed(createInitialState(), [['WHITE', 3, 5], ['BLACK', 5, 5, { layer: 1 }]]);
    s = play(s, PASS).nextState;
    expect(computeCost(s, 'WHITE', { type: 'PLACE_STONE', layer: 0, x: 4, y: 5 })).toBe(1);
  });

  it('forbids cloaked placement inside an enemy orbital zone', () => {
    let s = seed(createInitialState(), [['BLACK', 5, 5, { layer: 1 }]]);
    s = play(s, PASS).nextState;
    expect(applyAction(s, ground(4, 4, true))).toMatchObject({ valid: false, error: 'CLOAK_DENIED_BY_ORBITAL' });
    expect(applyAction(s, ground(3, 3, true)).valid).toBe(true); // just outside
  });

  it('expires after 8 of its owner\'s turns', () => {
    let s = play(createInitialState(), orbital(5, 5)).nextState; // owner turn 1
    expect(at(s, 5, 5, 1)!.ttl).toBe(7);
    let k = 0;
    const filler = () => ground(k % 13, 12 - Math.floor(k++ / 13));
    for (let i = 2; i <= 7; i++) s = playAll(s, [filler(), filler()]); // White, Black
    expect(at(s, 5, 5, 1)!.ttl).toBe(1);
    s = play(s, filler()).nextState; // White
    const r = play(s, filler()); // Black's 8th turn
    expect(at(r.nextState, 5, 5, 1)).toBeNull();
    expect(r.events).toContainEqual({ type: 'ORBITAL_EXPIRED', payload: { x: 5, y: 5, owner: 'BLACK' } });
  });
});

// ---------------------------------------------------------------------------
// Mandatory test 5: State sanitization
// ---------------------------------------------------------------------------

describe('5. State sanitization', () => {
  it('nulls opponent CLOAKED stones and keeps everything else', () => {
    const s = seed(createInitialState(), [
      ['WHITE', 1, 1, { cloaked: true }],
      ['WHITE', 2, 2, { cloaked: true }],
      ['WHITE', 3, 3],
      ['BLACK', 4, 4, { cloaked: true }],
    ]);
    const view = sanitizeStateForPlayer(s, 'BLACK');
    for (const row of view.grid[0]) {
      for (const stone of row) {
        if (stone) expect(stone.owner === 'WHITE' && stone.visibility === 'CLOAKED').toBe(false);
      }
    }
    expect(view.grid[0][1][1]).toBeNull();
    expect(view.grid[0][2][2]).toBeNull();
    expect(view.grid[0][3][3]).not.toBeNull(); // public enemy stone
    expect(view.grid[0][4][4]!.visibility).toBe('CLOAKED'); // own cloaked stone
    expect(view.positionHashes).toEqual([]); // hashes encode hidden stones
    expect(view.viewer).toBe('BLACK');

    // White sees its own stones but not Black's cloaked one.
    const wv = sanitizeStateForPlayer(s, 'WHITE');
    expect(wv.grid[0][1][1]).not.toBeNull();
    expect(wv.grid[0][4][4]).toBeNull();

    // Server state untouched.
    expect(s.grid[0][1][1]).not.toBeNull();
  });

  it('returns a copy that cannot alias server state', () => {
    const s = seed(createInitialState(), [['WHITE', 3, 3]]);
    const view = sanitizeStateForPlayer(s, 'BLACK');
    view.grid[0][3][3]!.owner = 'BLACK';
    expect(s.grid[0][3][3]!.owner).toBe('WHITE');
  });

  it('filters private events (cloaked placements) from the opponent', () => {
    const r = play(createInitialState(), ground(4, 4, true));
    expect(sanitizeEventsForPlayer(r.events, 'WHITE').some((e) => e.type === 'PLACED')).toBe(false);
    expect(sanitizeEventsForPlayer(r.events, 'BLACK').some((e) => e.type === 'PLACED')).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Additional coverage
// ---------------------------------------------------------------------------

describe('Validation & core rules', () => {
  it('rejects suicide and leaves state untouched', () => {
    const s = seed(createInitialState(), [['BLACK', 0, 1], ['BLACK', 1, 0]]);
    const w = play(s, PASS).nextState;
    const r = applyAction(w, ground(0, 0));
    expect(r).toMatchObject({ valid: false, error: 'SUICIDE_MOVE' });
    expect(r.nextState).toBe(w);
  });

  it('counts an enemy cloaked stone as occupied (not a liberty)', () => {
    // Black at (0,0) would have neighbours (0,1)=hidden White and (1,0)=White → no liberties.
    const s = seed(createInitialState(), [['WHITE', 0, 1, { cloaked: true }], ['WHITE', 1, 0]]);
    expect(applyAction(s, ground(0, 0))).toMatchObject({ valid: false, error: 'SUICIDE_MOVE' });
  });

  it('enforces positional superko on an immediate ko recapture', () => {
    //    0 1 2 3
    // 0  . B W .
    // 1  B W . W
    // 2  . B W .
    let s = seed(createInitialState(), [
      ['BLACK', 1, 0], ['BLACK', 0, 1], ['BLACK', 1, 2],
      ['WHITE', 2, 0], ['WHITE', 1, 1], ['WHITE', 3, 1], ['WHITE', 2, 2],
    ]);
    const take = play(s, ground(2, 1)); // Black takes the ko
    expect(take.nextState.prisoners.BLACK).toBe(1);
    const retake = applyAction(take.nextState, ground(1, 1));
    expect(retake).toMatchObject({ valid: false, error: 'SUPERKO_VIOLATION' });
  });

  it('rejects out-of-bounds, occupied, bad layers and unaffordable moves', () => {
    const s = createInitialState('SYMMETRIC', { resources: { BLACK: 2 } });
    expect(applyAction(s, ground(13, 0)).error).toBe('OUT_OF_BOUNDS');
    expect(applyAction(s, ground(-1, 0)).error).toBe('OUT_OF_BOUNDS');
    expect(applyAction(s, { type: 'PLACE_STONE', layer: 3 as Layer, x: 0, y: 0 }).error).toBe('INVALID_LAYER');
    expect(applyAction(s, { type: 'PLACE_STONE', layer: 1, x: 0, y: 0, cloaked: true }).error).toBe('INVALID_CLOAK_LAYER');
    expect(applyAction(s, orbital(0, 0)).error).toBe('INSUFFICIENT_RESOURCES');
    const t = playAll(s, [ground(0, 0), PASS]);
    expect(applyAction(t, ground(0, 0)).error).toBe('OCCUPIED');
  });

  it('never mutates the input state', () => {
    const s = seed(createInitialState(), [['WHITE', 5, 5], ['BLACK', 4, 5], ['BLACK', 6, 5], ['BLACK', 5, 4]]);
    const snapshot = deepCopy(s);
    applyAction(s, ground(5, 6));
    applyAction(s, cyber(5, 5));
    applyAction(s, orbital(5, 5));
    applyAction(s, PASS);
    expect(s).toEqual(snapshot);
  });

  it('is deterministic', () => {
    const seq = [ground(3, 3), ground(4, 4, true), orbital(6, 6), cyber(4, 3), ground(5, 5), PASS];
    const a = playAll(createInitialState(), seq);
    const b = playAll(createInitialState(), seq);
    expect(a).toEqual(b);
  });

  it('awards +1 for surrounding an empty resource node on 3 of 4 sides', () => {
    const s = seed(createInitialState(), [['BLACK', 2, 3], ['BLACK', 4, 3]]);
    const r = play(s, ground(3, 2));
    expect(incomeOf(r)).toBe(1);
    expect(r.nextState.resources.BLACK).toBe(100);
  });

  it('awards +1 for occupying a node with an unjammed stone', () => {
    const r = play(createInitialState(), ground(6, 6));
    expect(incomeOf(r)).toBe(1);
  });
});

describe('Game end & scoring', () => {
  it('ends SYMMETRIC games after two consecutive passes', () => {
    let s = play(createInitialState(), ground(0, 0)).nextState;
    s = playAll(s, [PASS, PASS]);
    expect(s.isGameOver).toBe(true);
    expect(s.winner).toBe('BLACK'); // lone stone owns the whole board
    expect(calculateScore(s).BLACK.total).toBe(169);
    expect(applyAction(s, PASS)).toMatchObject({ valid: false, error: 'GAME_OVER' });
  });

  it('a placement resets the pass counter', () => {
    const s = playAll(createInitialState(), [PASS, ground(0, 0), PASS]);
    expect(s.isGameOver).toBe(false);
  });

  it('empty board is a draw', () => {
    const s = playAll(createInitialState(), [PASS, PASS]);
    expect(s.winner).toBe('DRAW');
  });

  it('jammed stones do not claim territory', () => {
    const s = seed(createInitialState(), [['BLACK', 0, 0, { jam: 1 }]]);
    expect(calculateScore(s).BLACK.territory).toBe(0);
  });
});

describe('ASYMMETRIC mode', () => {
  it('sets up Superpower vs Insurgent', () => {
    const s = createInitialState('ASYMMETRIC');
    expect(s.resources).toEqual({ BLACK: 120, WHITE: 75 });
    expect(s.maxTurns).toBe(120);
    for (const [x, y] of [[3, 3], [9, 3], [3, 9], [9, 9]]) expect(at(s, x, y)!.owner).toBe('BLACK');
    expect(at(s, 6, 6, 1)).toMatchObject({ owner: 'BLACK', ttl: 8 });
  });

  it('Insurgent ignores orbital surcharge and cloaks for 1', () => {
    const s = play(createInitialState('ASYMMETRIC'), PASS).nextState;
    expect(computeCost(s, 'WHITE', { type: 'PLACE_STONE', layer: 0, x: 5, y: 5 })).toBe(1);
    expect(computeCost(s, 'WHITE', { type: 'PLACE_STONE', layer: 0, x: 0, y: 0, cloaked: true })).toBe(1);
    expect(applyAction(s, ground(5, 5, true)).error).toBe('CLOAK_DENIED_BY_ORBITAL');
  });

  it('Insurgent wins if Superpower is below 60% at the turn limit', () => {
    const s = playAll(createInitialState('ASYMMETRIC', { maxTurns: 2 }), [ground(0, 0), ground(12, 0, true)]);
    // White's cloaked stone still contests the shared empty region.
    expect(s.isGameOver).toBe(true);
    expect(s.winner).toBe('WHITE');
  });

  it('Superpower wins if it holds the board at the limit', () => {
    const s = playAll(createInitialState('ASYMMETRIC', { maxTurns: 2 }), [ground(0, 0), PASS]);
    expect(s.isGameOver).toBe(true);
    expect(s.winner).toBe('BLACK');
  });
});
