// Bot-vs-bot balance simulation: npm run simulate [games]
import { playBotTurn } from '../src/ai/runner';
import { GameServer } from '../src/server/GameServer';
import type { GameMode, RulesetId } from '../src/engine/types';

const games = Number(process.argv[2] ?? 20);
for (const ruleset of ['CLASSIC', 'REVISED'] as RulesetId[]) {
  for (const mode of ['SYMMETRIC', 'ASYMMETRIC'] as GameMode[]) {
    const wins = { BLACK: 0, WHITE: 0, DRAW: 0 };
    let plies = 0;
    const t0 = Date.now();
    for (let g = 0; g < games; g++) {
      const s = new GameServer(mode, { ruleset });
      let n = 0;
      while (!s.isGameOver && n < 400) {
        playBotTurn(s, s.activePlayer, 1000 + g * 7 + (s.activePlayer === 'BLACK' ? 0 : 3));
        n++;
      }
      plies += n;
      const rep = s.gameOver();
      wins[rep ? rep.winner : 'DRAW']++;
    }
    const ms = Date.now() - t0;
    console.log(`${ruleset.padEnd(8)} ${mode.padEnd(11)} B ${wins.BLACK} / W ${wins.WHITE} / D ${wins.DRAW}  avg ${Math.round(plies / games)} plies  ${(ms / plies).toFixed(1)} ms/move`);
  }
}
