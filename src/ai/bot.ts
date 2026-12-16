// Heuristic bot (HANDOFF.md Phase 3).
//
// Plays from a sanitized PlayerView only — it never sees hidden enemy stones,
// so it can bump into them just like a human. Deterministic: tie-breaks use a
// seeded PRNG, never Math.random.
//
// Search: 1-ply scoring of every candidate, then a 2-ply refinement of the best
// few that subtracts the opponent's best capturing reply.

import { findGroups, footprint3x3, neighbors, type Group } from '../engine/board';
import { applyAction, calculateScore, countControlledNodes, opponent, superpowerMeetsObjective } from '../engine/engine';
import type { GameAction, GameState, Player, PlayerView, Point } from '../engine/types';

export const WEIGHTS = {
  capture: 15, // per enemy stone captured
  saveAtari: 12, // per own stone rescued from atari
  node: 8, // per resource node gained
  cyberTarget: 18, // pulse that hits an enemy stone with <= 2 liberties
  orbitalContested: 6, // orbital over a contested cluster
  orbitalReveal: 5, // per hidden stone revealed by an orbital
  atariEnemy: 4, // per enemy stone put in atari
  selfAtari: -8, // per own stone left in atari
  fillOwnEye: -25,
  firstLine: -4,
  secondLine: -1.5,
  thirdFourthLine: 1.5,
  contact: 0.7, // per enemy stone within distance 2
  friendly: 0.5, // per own stone within distance 2 (capped)
  liberty: 0.3, // per liberty of the placed stone's group
  ownTerritory: -6, // filling a settled region you already own
  enemyTerritory: -2, // public stone into a settled enemy region (stealth is better)
  costPerResource: -1.2,
  stealthInvasion: 1.5,
  replyCapture: -12, // 2-ply: per stone the opponent can capture in reply
  passThreshold: 1,
} as const;

type Place = Extract<GameAction, { type: 'PLACE_STONE' }>;

interface Scored {
  action: GameAction;
  score: number;
}

/** mulberry32 — small deterministic PRNG. */
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Treat the bot's own view as a playable state (unknown values filled conservatively). */
function viewToState(view: PlayerView): GameState {
  const me = view.viewer;
  const them = opponent(me);
  return {
    ...view,
    resources: { [me]: view.resources[me] ?? 0, [them]: view.resources[them] ?? 999 } as Record<Player, number>,
    positionHashes: [],
  };
}

const key = (p: Point) => `${p.x},${p.y}`;

function groupOf(groups: Group[], p: Point): Group | undefined {
  return groups.find((g) => g.stones.some((s) => s.x === p.x && s.y === p.y));
}

/**
 * Rank every candidate action, best first. The last entry is always PASS, so a
 * caller can walk the list and submit the first move the server accepts
 * (the bot can't check superko itself: the server keeps that history private).
 */
export function rankActions(view: PlayerView, seed = 1): Scored[] {
  const me = view.viewer;
  const them = opponent(me);
  const state = viewToState(view);
  if (state.isGameOver || state.activePlayer !== me) return [{ action: { type: 'PASS' }, score: 0 }];

  const N = state.boardSize;
  const rand = prng(seed ^ Math.imul(state.turn, 2654435761));
  const ground = state.grid[0];
  const groupsBefore = findGroups(ground);
  const nodesBefore = countControlledNodes(state, me);
  const myResources = state.resources[me];
  const ownOrbitals = state.grid[1].flat().filter((s) => s?.owner === me).length;
  const insurgent = state.mode === 'ASYMMETRIC' && me === 'WHITE';
  // Spend more carefully when the treasury is small.
  const costWeight = WEIGHTS.costPerResource * Math.max(1, 40 / Math.max(10, myResources));

  // Rough count of enemy stones we cannot see: their moves so far minus what is
  // visible or already captured (a few moves are assumed spent elsewhere).
  let visibleEnemy = 0;
  let emptyPoints = 0;
  for (const row of ground) for (const c of row) {
    if (c?.owner === them) visibleEnemy++;
    if (!c) emptyPoints++;
  }
  const enemyMoves = Math.floor((state.turn - (me === 'BLACK' ? 1 : 0)) / 2);
  const hiddenGuess = Math.max(0, enemyMoves - visibleEnemy - state.prisoners[me] - Math.ceil(enemyMoves * 0.25));
  const nodeKeys = new Set(state.resourceNodes.map(key));

  const candidates: Place[] = [];
  const nearEnemy = new Set<string>();
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const s = ground[y][x];
      if (s && s.owner === them) {
        nearEnemy.add(key({ x, y }));
        for (const n of neighbors(N, x, y)) nearEnemy.add(key(n));
      }
    }
  }
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      if (!ground[y][x]) {
        candidates.push({ type: 'PLACE_STONE', layer: 0, x, y });
        if (state.turn > 4) candidates.push({ type: 'PLACE_STONE', layer: 0, x, y, cloaked: true });
      }
      if (nearEnemy.has(key({ x, y })) && state.cyberCooldown[me] === 0) {
        candidates.push({ type: 'PLACE_STONE', layer: 2, x, y });
      }
      if (ownOrbitals < 2 && !state.grid[1][y][x]) {
        const zone = footprint3x3(N, x, y);
        const stonesInZone = zone.filter((p) => ground[p.y][p.x]).length;
        const sweep = hiddenGuess >= 3 && zone.some((p) => nodeKeys.has(key(p)) || ground[p.y][p.x]?.owner === me);
        if (stonesInZone >= 3 || sweep) candidates.push({ type: 'PLACE_STONE', layer: 1, x, y });
      }
    }
  }

  const region = settledRegions(state);
  const scored: (Scored & { next: GameState })[] = [];
  for (const action of candidates) {
    const r = applyAction(state, action);
    if (!r.valid) continue;
    const next = r.nextState;
    const cost = (r.events.find((e) => e.type === 'PLACED')?.payload.cost as number) ?? 0;
    let score = costWeight * cost;

    const captured = r.events
      .filter((e) => e.type === 'CAPTURED' && e.payload.owner === them)
      .reduce((n, e) => n + (e.payload.count as number), 0);
    score += WEIGHTS.capture * captured;

    const groupsAfter = findGroups(next.grid[0]);
    // Rescue own groups in atari (or jammed stones boxed in at 0 liberties, awaiting capture).
    for (const g of groupsBefore) {
      if (g.owner !== me || g.liberties.length > 1) continue;
      const after = groupOf(groupsAfter, g.stones[0]);
      if (after && after.liberties.length > g.liberties.length && after.liberties.length >= (g.liberties.length === 0 ? 1 : 2)) {
        score += WEIGHTS.saveAtari * g.stones.length;
      }
    }
    // Put enemy groups into atari.
    for (const g of groupsAfter) {
      if (g.owner !== them || g.liberties.length !== 1) continue;
      const before = groupOf(groupsBefore, g.stones[0]);
      if (before && before.liberties.length > 1) score += WEIGHTS.atariEnemy * g.stones.length;
    }

    score += WEIGHTS.node * (countControlledNodes(next, me) - nodesBefore);

    if (action.layer === 0) {
      const p = { x: action.x, y: action.y };
      const mine = groupOf(groupsAfter, p);
      if (mine) {
        if (mine.liberties.length === 1 && captured === 0) score += WEIGHTS.selfAtari * mine.stones.length;
        score += WEIGHTS.liberty * mine.liberties.length;
      }
      const ns = neighbors(N, p.x, p.y);
      if (ns.every((n) => ground[n.y][n.x]?.owner === me)) score += WEIGHTS.fillOwnEye;
      const owner = region.get(key(p));
      if (owner === me && captured === 0) score += WEIGHTS.ownTerritory;
      else if (owner === them) score += action.cloaked ? 1 : WEIGHTS.enemyTerritory;
      const edge = Math.min(p.x, p.y, N - 1 - p.x, N - 1 - p.y);
      if (edge === 0) score += WEIGHTS.firstLine;
      else if (edge === 1 && state.turn < 60) score += WEIGHTS.secondLine;
      else if (edge === 2 || edge === 3) score += WEIGHTS.thirdFourthLine;
      let own = 0;
      let foe = 0;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          if (Math.abs(dx) + Math.abs(dy) > 2) continue;
          const s = ground[p.y + dy]?.[p.x + dx];
          if (s?.owner === me) own++;
          else if (s?.owner === them) foe++;
        }
      }
      score += WEIGHTS.friendly * Math.min(own, 3) + WEIGHTS.contact * Math.min(foe, 4);
      if (action.cloaked) score += foe > own ? WEIGHTS.stealthInvasion : insurgent ? 0 : -2;
      else if (insurgent && foe > own) score -= 1; // insurgents prefer to invade unseen
    } else if (action.layer === 2) {
      // Only worth it when isolating a fresh (not already jammed) stone leaves it
      // with <= 2 liberties AND that achieves something: a kill, a doomed stone
      // (0 liberties, dies next turn in REVISED) or an atari.
      let good = 0;
      let doomed = 0;
      for (const e of r.events) {
        if (e.type !== 'JAMMED') continue;
        const p = { x: e.payload.x as number, y: e.payload.y as number };
        if ((ground[p.y][p.x]?.jammedTurnsRemaining ?? 0) > 0) continue; // re-jamming is wasted
        const g = groupOf(groupsAfter, p);
        const libs = g ? g.liberties.length : 0;
        if (libs <= 2) good++;
        if (g && libs === 0) doomed++;
        else if (libs === 1) score += WEIGHTS.atariEnemy;
      }
      const shotDown = r.events.filter((e) => e.type === 'ORBITAL_DESTROYED').length;
      score += good > 0 && (captured > 0 || doomed > 0) ? WEIGHTS.cyberTarget : -20;
      score += WEIGHTS.capture * 0.7 * doomed + 10 * shotDown;
      if (shotDown > 0 && good === 0) score += 20; // anti-satellite shot on its own
    } else {
      const zone = footprint3x3(N, action.x, action.y);
      const mine = zone.filter((p) => ground[p.y][p.x]?.owner === me).length;
      const foe = zone.filter((p) => ground[p.y][p.x]?.owner === them).length;
      const revealed = r.events.filter((e) => e.type === 'STEALTH_REVEALED').length;
      // Expected hidden stones swept, spread evenly over the empty points we can see.
      const emptyInZone = zone.filter((p) => !ground[p.y][p.x]).length;
      const expected = emptyPoints > 0 ? (hiddenGuess * emptyInZone) / emptyPoints : 0;
      const coversNode = zone.some((p) => nodeKeys.has(key(p)));
      score += mine > 0 && foe > 0 ? WEIGHTS.orbitalContested : expected >= 0.5 ? 0 : -10;
      score += WEIGHTS.orbitalReveal * (revealed + 1.5 * expected) + (coversNode && hiddenGuess >= 3 ? 3 : 0);
    }

    scored.push({ action, score: score + rand() * 0.3, next });
  }

  scored.sort((a, b) => b.score - a.score);

  // 2-ply: penalise the best few by the opponent's strongest capture in reply.
  for (const c of scored.slice(0, 8)) {
    c.score += WEIGHTS.replyCapture * bestReplyCapture(c.next, them);
  }
  scored.sort((a, b) => b.score - a.score);

  const out: Scored[] = scored.map(({ action, score }) => ({ action, score }));
  const best = out[0];
  const est = calculateScore(state);
  const opponentPassed = state.consecutivePasses > 0;
  // Would the game, ended right now, go my way (by what I can see)?
  const winningNow =
    state.mode === 'ASYMMETRIC'
      ? superpowerMeetsObjective(state, est) === (me === 'BLACK')
      : est[me].total > est[them].total;
  const shouldPass =
    !best ||
    (opponentPassed && winningNow) ||
    (best.score < WEIGHTS.passThreshold && (state.mode === 'SYMMETRIC' || winningNow)) ||
    state.turn > N * N * 2;
  const pass: Scored = { action: { type: 'PASS' }, score: 0 };
  return shouldPass ? [pass, ...out] : [...out, pass];
}

/** Largest number of `attacker`'s enemies it could capture with one ground stone. */
function bestReplyCapture(state: GameState, attacker: Player): number {
  const victims = findGroups(state.grid[0]).filter((g) => g.owner !== attacker && g.liberties.length === 1);
  if (!victims.length) return 0;
  const s: GameState = { ...state, activePlayer: attacker, resources: { ...state.resources, [attacker]: 99 } };
  let best = 0;
  for (const g of victims) {
    const lib = g.liberties[0];
    const r = applyAction(s, { type: 'PLACE_STONE', layer: 0, x: lib.x, y: lib.y });
    if (!r.valid) continue;
    const n = r.events.filter((e) => e.type === 'CAPTURED').reduce((a, e) => a + (e.payload.count as number), 0);
    best = Math.max(best, n);
  }
  return best;
}

/** Convenience: the single best action. */
export function chooseAction(view: PlayerView, seed = 1): GameAction {
  return rankActions(view, seed)[0].action;
}

/**
 * Empty regions of at most 20 points bordered by a single colour: settled
 * territory, as far as the bot can see. Larger regions are still open.
 */
function settledRegions(state: GameState): Map<string, Player> {
  const N = state.boardSize;
  const g = state.grid[0];
  const out = new Map<string, Player>();
  const seen = new Set<string>();
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      if (g[y][x] || seen.has(key({ x, y }))) continue;
      const pts: Point[] = [];
      const owners = new Set<Player>();
      const stack: Point[] = [{ x, y }];
      seen.add(key({ x, y }));
      while (stack.length) {
        const p = stack.pop()!;
        pts.push(p);
        for (const n of neighbors(N, p.x, p.y)) {
          const s = g[n.y][n.x];
          if (s) owners.add(s.owner);
          else if (!seen.has(key(n))) {
            seen.add(key(n));
            stack.push(n);
          }
        }
      }
      if (owners.size === 1 && pts.length <= 20) {
        const [o] = owners;
        for (const p of pts) out.set(key(p), o);
      }
    }
  }
  return out;
}
