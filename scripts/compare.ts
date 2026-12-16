// Head-to-head: the current bot vs the bot at a git ref, alternating colours.
//   npm run compare -- [ref=HEAD] [games=10] [SYMMETRIC|ASYMMETRIC]
// Reports wins, average game length and how much of the board ends decided.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { rankActions as currentRank } from '../src/ai/bot';
import type { GameMode, Player, RulesetId } from '../src/engine/types';
import { GameServer } from '../src/server/GameServer';

const [ref = 'HEAD', gamesArg = '10', modeArg = 'SYMMETRIC'] = process.argv.slice(2);
const games = Number(gamesArg);
const mode = modeArg as GameMode;

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const source = execFileSync('git', ['show', `${ref}:src/ai/bot.ts`], { cwd: root, encoding: 'utf8' });
const dir = join(root, 'node_modules', '.cache', 'compare');
mkdirSync(dir, { recursive: true });
const file = join(dir, 'bot.ts');
writeFileSync(file, source.replaceAll("'../engine/", `'${join(root, 'src', 'engine')}/`));
const { rankActions: baselineRank } = (await import(pathToFileURL(file).href)) as { rankActions: typeof currentRank };

for (const ruleset of ['REVISED', 'CLASSIC'] as RulesetId[]) {
  let cur = 0, base = 0, draws = 0, plies = 0, decided = 0;
  for (let g = 0; g < games; g++) {
    const curSide: Player = g % 2 === 0 ? 'BLACK' : 'WHITE';
    const s = new GameServer(mode, { ruleset });
    let n = 0;
    while (!s.isGameOver && n < 400) {
      const p = s.activePlayer;
      const ranked = (p === curSide ? currentRank : baselineRank)(s.view(p), 1000 + g * 13 + n);
      if (!ranked.some(({ action }) => s.submit(p, action).ok)) s.submit(p, { type: 'PASS' });
      n++;
    }
    plies += n;
    const r = s.gameOver();
    if (!r || r.winner === 'DRAW') draws++;
    else if (r.winner === curSide) cur++;
    else base++;
    if (r) decided += (r.score.control.BLACK + r.score.control.WHITE) / r.finalState.boardSize ** 2;
  }
  console.log(
    `${ruleset.padEnd(8)} ${mode.padEnd(11)} current ${cur} / ${ref} ${base} / draw ${draws}` +
      `  avg ${Math.round(plies / games)} plies  ${Math.round((decided / games) * 100)}% of board decided`,
  );
}
