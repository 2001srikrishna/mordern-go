import { describe, expect, it } from 'vitest';
import { chooseAction, influenceMap, rankActions } from '../src/ai/bot';
import { playBotTurn } from '../src/ai/runner';
import { hashGround } from '../src/engine/board';
import { applyAction, createInitialState, sanitizeStateForPlayer } from '../src/engine/engine';
import type { GameState, Player } from '../src/engine/types';
import { GameServer } from '../src/server/GameServer';

const deepCopy = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
function seed(state: GameState, stones: [Player, number, number, boolean?][]): GameState {
  const s = deepCopy(state);
  for (const [owner, x, y, cloaked] of stones) {
    s.grid[0][y][x] = {
      id: `s-${x}-${y}`, owner, layer: 0, visibility: cloaked ? 'CLOAKED' : 'PUBLIC',
      jammedTurnsRemaining: 0, ttl: null, placedAtTurn: 0,
    };
  }
  s.positionHashes = [hashGround(s.grid[0])];
  return s;
}

describe('Heuristic bot', () => {
  it('opens with a legal move', () => {
    const s = createInitialState();
    const a = chooseAction(sanitizeStateForPlayer(s, 'BLACK'));
    expect(applyAction(s, a).valid).toBe(true);
    expect(a.type).toBe('PLACE_STONE');
  });

  it('captures a stone in atari', () => {
    const s = seed(createInitialState(), [['WHITE', 5, 5], ['BLACK', 4, 5], ['BLACK', 6, 5], ['BLACK', 5, 4]]);
    expect(chooseAction(sanitizeStateForPlayer(s, 'BLACK'))).toMatchObject({ layer: 0, x: 5, y: 6 });
  });

  it('rescues its own stone from atari', () => {
    let s = seed(createInitialState(), [['WHITE', 5, 5], ['BLACK', 4, 5], ['BLACK', 6, 5], ['BLACK', 5, 4]]);
    // Black's pulse is recharging, so extending really does save the stone.
    s = { ...s, activePlayer: 'WHITE', cyberCooldown: { BLACK: 2, WHITE: 0 } };
    expect(chooseAction(sanitizeStateForPlayer(s, 'WHITE'))).toMatchObject({ layer: 0, x: 5, y: 6 });
  });

  it('sees that a pulse reply would kill the rescue (Classic: jammed boxed-in stones die at once)', () => {
    let s = seed(createInitialState(), [['WHITE', 5, 5], ['BLACK', 4, 5], ['BLACK', 6, 5], ['BLACK', 5, 4]]);
    s = { ...s, activePlayer: 'WHITE' };
    const ranked = rankActions(sanitizeStateForPlayer(s, 'WHITE'));
    const rescue = ranked.find((r) => r.action.type === 'PLACE_STONE' && r.action.layer === 0 && !r.action.cloaked && r.action.x === 5 && r.action.y === 6)!;
    const calm = { ...s, cyberCooldown: { BLACK: 2, WHITE: 0 } };
    const calmRescue = rankActions(sanitizeStateForPlayer(calm, 'WHITE')).find((r) => r.action.type === 'PLACE_STONE' && r.action.layer === 0 && !r.action.cloaked && r.action.x === 5 && r.action.y === 6)!;
    expect(rescue.score).toBeLessThan(calmRescue.score - 5);
  });

  it('is deterministic for a given seed', () => {
    const v = sanitizeStateForPlayer(createInitialState(), 'BLACK');
    expect(rankActions(v, 42).slice(0, 5)).toEqual(rankActions(v, 42).slice(0, 5));
  });

  it('only knows what its view shows (it can bump into hidden stones)', () => {
    // A hidden White stone sits on the point Black would capture... from Black's view it is empty.
    const s = seed(createInitialState(), [['WHITE', 5, 5], ['BLACK', 4, 5], ['BLACK', 6, 5], ['BLACK', 5, 4], ['WHITE', 5, 6, true]]);
    const view = sanitizeStateForPlayer(s, 'BLACK');
    expect(view.grid[0][6][5]).toBeNull();
    const a = chooseAction(view);
    const r = applyAction(s, a);
    expect(r.events.some((e) => e.type === 'STEALTH_REVEALED')).toBe(true);
  });

  describe('endgame', () => {
    const walls = (bx: number, wx: number) => {
      const stones: [Player, number, number][] = [];
      for (let y = 0; y < 13; y++) stones.push(['BLACK', bx, y], ['WHITE', wx, y]);
      return seed(createInitialState(), stones);
    };

    it('claims neutral points instead of passing, even after the opponent passed', () => {
      // Black wall on column 5, White wall on column 7: column 6 is no-man's-land.
      const s = { ...walls(5, 7), consecutivePasses: 1 };
      const a = chooseAction(sanitizeStateForPlayer(s, 'BLACK'));
      expect(a).toMatchObject({ type: 'PLACE_STONE', layer: 0, x: 6 });
    });

    it('passes back when the board is settled and it is ahead', () => {
      // Walls touch: nothing left to gain; Black owns 8 columns to White's 5.
      const s = { ...walls(7, 8), consecutivePasses: 1 };
      expect(chooseAction(sanitizeStateForPlayer(s, 'BLACK'))).toEqual({ type: 'PASS' });
    });

    it('does not fill its own settled territory', () => {
      const s = walls(7, 8);
      const a = chooseAction(sanitizeStateForPlayer(s, 'BLACK'));
      if (a.type === 'PLACE_STONE') expect(a.x).toBeGreaterThan(7);
    });

    it('does not resign the board early in an open position', () => {
      const s = seed(createInitialState(), [['BLACK', 3, 3], ['WHITE', 9, 9]]);
      expect(chooseAction(sanitizeStateForPlayer(s, 'BLACK')).type).toBe('PLACE_STONE');
    });
  });

  for (const ruleset of ['CLASSIC', 'REVISED'] as const) {
    it(`plays a full ${ruleset} asymmetric game against itself through the server`, () => {
      const srv = new GameServer('ASYMMETRIC', { ruleset });
      let n = 0;
      while (!srv.isGameOver && n < 200) {
        expect(playBotTurn(srv, srv.activePlayer, n).ok).toBe(true);
        n++;
      }
      expect(srv.isGameOver).toBe(true);
      expect(srv.gameOver()!.winner).toMatch(/BLACK|WHITE/);
    }, 30_000);
  }
  describe('area estimate', () => {
    it('does not project influence through an enemy wall', () => {
      const base = createInitialState();
      const N = base.boardSize;
      const wall: [Player, number, number][] = [];
      for (let y = 0; y < N; y++) wall.push(['WHITE', 5, y]);
      const without = influenceMap(seed(base, wall).grid[0], 'BLACK');
      const withStone = influenceMap(seed(base, [...wall, ['BLACK', 4, 6]]).grid[0], 'BLACK');
      for (let x = 6; x < N; x++) {
        for (let y = 0; y < N; y++) expect(withStone[y * N + x]).toBe(without[y * N + x]);
      }
      expect(withStone[6 * N + 3]).toBeGreaterThan(without[6 * N + 3]);
    });

    it('counts a small region walled off by one colour as owned', () => {
      const base = createInitialState();
      const N = base.boardSize;
      const corner: [Player, number, number][] = [['BLACK', 2, 0], ['BLACK', 2, 1], ['BLACK', 2, 2], ['BLACK', 1, 2], ['BLACK', 0, 2]];
      const map = influenceMap(seed(base, corner).grid[0], 'BLACK');
      expect(map[0 * N + 0]).toBeGreaterThan(2);
    });
  });
});
