import { describe, expect, it } from 'vitest';
import { GameServer } from '../src/server/GameServer';

const cloak = (x: number, y: number) => ({ type: 'PLACE_STONE' as const, layer: 0 as const, x, y, cloaked: true });
const stone = (x: number, y: number) => ({ type: 'PLACE_STONE' as const, layer: 0 as const, x, y });

describe('GameServer (sanitization boundary)', () => {
  it('rejects moves from the player who is not on turn', () => {
    const s = new GameServer('SYMMETRIC');
    expect(s.submit('WHITE', stone(0, 0))).toMatchObject({ ok: false, error: 'NOT_YOUR_TURN' });
  });

  it('never exposes hidden stones through views or the log', () => {
    const s = new GameServer('SYMMETRIC');
    s.submit('BLACK', cloak(4, 4));
    expect(s.view('WHITE').grid[0][4][4]).toBeNull();
    expect(s.view('BLACK').grid[0][4][4]).not.toBeNull();
    expect(s.view('WHITE').positionHashes).toEqual([]);

    const wlog = s.logFor('WHITE');
    expect(wlog).toHaveLength(1);
    expect(wlog[0].covert).toBe(true);
    expect(JSON.stringify(wlog)).not.toContain('"x":4');
    expect(s.logFor('BLACK')[0].covert).toBe(false);
  });

  it('returns only events the submitter may see', () => {
    const s = new GameServer('SYMMETRIC');
    s.submit('BLACK', cloak(4, 4));
    // White jams around the hidden stone without knowing it is there.
    const r = s.submit('WHITE', { type: 'PLACE_STONE', layer: 2, x: 4, y: 5 });
    expect(r.ok).toBe(true);
    expect(r.events.some((e) => e.type === 'JAMMED')).toBe(false);
    expect(s.logFor('BLACK').at(-1)!.events.some((e) => e.type === 'JAMMED')).toBe(true);
  });

  it('releases the full board only once the game is over', () => {
    const s = new GameServer('SYMMETRIC');
    s.submit('BLACK', cloak(4, 4));
    expect(s.gameOver()).toBeNull();
    s.submit('WHITE', { type: 'PASS' });
    s.submit('BLACK', { type: 'PASS' });
    const rep = s.gameOver()!;
    expect(rep.winner).toBe('BLACK');
    expect(rep.finalState.grid[0][4][4]!.visibility).toBe('CLOAKED');
  });

  it('round-trips through a snapshot', () => {
    const s = new GameServer('ASYMMETRIC');
    s.submit('BLACK', stone(0, 0));
    const t = GameServer.restore(s.snapshot());
    expect(t.view('WHITE')).toEqual(s.view('WHITE'));
    expect(t.activePlayer).toBe('WHITE');
  });
});
