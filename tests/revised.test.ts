import { describe, expect, it } from 'vitest';
import { groupAt, hashGround } from '../src/engine/board';
import { applyAction, calculateScore, createInitialState, sanitizeStateForPlayer } from '../src/engine/engine';
import type { GameAction, GameState, Layer, Player } from '../src/engine/types';

const deepCopy = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

type Seed = [Player, number, number, { layer?: Layer; cloaked?: boolean }?];
function seed(state: GameState, stones: Seed[]): GameState {
  const s = deepCopy(state);
  for (const [owner, x, y, o = {}] of stones) {
    const layer = o.layer ?? 0;
    s.grid[layer][y][x] = {
      id: `seed-${owner}-${layer}-${x}-${y}`, owner, layer,
      visibility: o.cloaked ? 'CLOAKED' : 'PUBLIC',
      jammedTurnsRemaining: 0, ttl: layer === 1 ? 8 : null, placedAtTurn: 0,
    };
  }
  s.positionHashes = [hashGround(s.grid[0])];
  return s;
}
const revised = (mode: 'SYMMETRIC' | 'ASYMMETRIC' = 'SYMMETRIC', opts = {}) => createInitialState(mode, { ruleset: 'REVISED', ...opts });
const ground = (x: number, y: number): GameAction => ({ type: 'PLACE_STONE', layer: 0, x, y });
const cyber = (x: number, y: number): GameAction => ({ type: 'PLACE_STONE', layer: 2, x, y });
const PASS: GameAction = { type: 'PASS' };
function play(s: GameState, a: GameAction): GameState {
  const r = applyAction(s, a);
  expect(r.error, JSON.stringify(a)).toBeUndefined();
  return r.nextState;
}

describe('REVISED ruleset', () => {
  it('starts with tighter budgets and side resource nodes', () => {
    expect(revised().resources).toEqual({ BLACK: 50, WHITE: 50 });
    expect(revised('ASYMMETRIC').resources).toEqual({ BLACK: 70, WHITE: 45 });
    const nodes = revised().resourceNodes.map((p) => `${p.x},${p.y}`).sort();
    expect(nodes).toEqual(['3,6', '6,3', '6,6', '6,9', '9,6'].sort());
    // The Superpower's corner stones no longer sit on nodes.
    const a = revised('ASYMMETRIC');
    for (const n of a.resourceNodes) expect(a.grid[0][n.y][n.x]).toBeNull();
  });

  it('hides the opponent treasury in player views', () => {
    const v = sanitizeStateForPlayer(revised(), 'BLACK');
    expect(v.resources).toEqual({ BLACK: 50, WHITE: null });
    expect(sanitizeStateForPlayer(createInitialState(), 'BLACK').resources.WHITE).toBe(100);
  });

  it('puts Cyber on a 3-own-turn cooldown', () => {
    let s = seed(revised(), [['WHITE', 6, 1], ['WHITE', 1, 6]]);
    s = play(s, cyber(6, 0));
    for (let i = 0; i < 3; i++) {
      s = play(s, ground(12, 12 - i)); // White
      expect(applyAction(s, cyber(1, 5)).error).toBe('CYBER_COOLDOWN');
      s = play(s, ground(0, 12 - i)); // Black does something else
    }
    s = play(s, ground(12, 8));
    expect(applyAction(s, cyber(1, 5)).valid).toBe(true);
  });

  it('a boxed-in jammed stone survives the pulse and dies on the jammer\'s next placement', () => {
    let s = seed(revised(), [
      ['BLACK', 0, 0], ['BLACK', 1, 0], ['BLACK', 2, 0], ['BLACK', 3, 0], ['BLACK', 4, 0],
      ['WHITE', 1, 1], ['WHITE', 2, 1], ['WHITE', 3, 1], ['WHITE', 4, 1],
    ]);
    s = play(s, PASS);
    s = play(s, cyber(2, 1)); // jams (2,0)
    expect(s.grid[0][2][0]).toBeNull(); // sanity: grid is [layer][y][x]
    expect(s.grid[0][0][2]).not.toBeNull(); // not captured yet
    expect(groupAt(s.grid[0], 2, 0)!.liberties).toHaveLength(0);

    // Black may play elsewhere (no false suicide from its own doomed stone).
    s = play(s, ground(10, 10));
    const r = applyAction(s, ground(10, 11)); // White's next placement anywhere
    expect(r.valid).toBe(true);
    expect(r.nextState.grid[0][0][2]).toBeNull();
    expect(r.nextState.prisoners.WHITE).toBe(1);
  });

  it('Cyber shoots down enemy orbitals in its footprint', () => {
    let s = seed(revised(), [['BLACK', 5, 5, { layer: 1 }]]);
    s = play(s, PASS);
    const r = applyAction(s, cyber(5, 4));
    expect(r.nextState.grid[1][5][5]).toBeNull();
    expect(r.events).toContainEqual({ type: 'ORBITAL_DESTROYED', payload: { x: 5, y: 5, owner: 'BLACK' } });
  });

  it('scores by area only (no prisoners)', () => {
    const s = { ...seed(revised(), [['BLACK', 0, 0]]), prisoners: { BLACK: 10, WHITE: 0 } };
    expect(calculateScore(s).BLACK.total).toBe(169);
    expect(calculateScore(s).WHITE.total).toBe(6.5); // komi
  });

  it('uses simple ko: immediate recapture is forbidden', () => {
    const s = seed(revised(), [
      ['BLACK', 1, 0], ['BLACK', 0, 1], ['BLACK', 1, 2],
      ['WHITE', 2, 0], ['WHITE', 1, 1], ['WHITE', 3, 1], ['WHITE', 2, 2],
    ]);
    const t = play(s, ground(2, 1));
    expect(applyAction(t, ground(1, 1)).error).toBe('KO_VIOLATION');
  });

  it('pays +1 per two nodes held', () => {
    let s = seed(revised(), [['BLACK', 6, 3]]);
    let r = applyAction(s, ground(3, 6)); // now on 2 nodes
    expect(r.events.find((e) => e.type === 'NODE_INCOME')!.payload.amount).toBe(1);
    s = seed(revised(), []);
    r = applyAction(s, ground(3, 6)); // only 1 node
    expect(r.events.some((e) => e.type === 'NODE_INCOME')).toBe(false);
  });

  it('Superpower needs 3 of 5 nodes at the deadline', () => {
    const base = revised('ASYMMETRIC', { maxTurns: 2 });
    // Black occupies 3 nodes; White sits in a corner.
    const s = seed(base, [['BLACK', 6, 3], ['BLACK', 3, 6], ['BLACK', 6, 9]]);
    const won = [ground(0, 1), ground(12, 12)].reduce(play, s);
    expect(won.winner).toBe('BLACK');
    const lost = [ground(0, 1), ground(12, 12)].reduce(play, base);
    expect(lost.winner).toBe('WHITE');
  });
});

describe('REVISED information hiding', () => {
  it('keeps node income private to its owner', () => {
    const s = seed(revised(), [['BLACK', 6, 3]]);
    const r = applyAction(s, ground(3, 6));
    const inc = r.events.find((e) => e.type === 'NODE_INCOME')!;
    expect(inc.privateTo).toBe('BLACK');
  });
});
