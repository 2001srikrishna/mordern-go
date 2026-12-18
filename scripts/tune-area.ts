// Tune the bot's area estimate against real outcomes.
//   npm run tune-area -- [games=12] [ref=HEAD]
// Plays games with the bot at a fixed git ref (so every setting is scored on the
// same positions), samples positions at 50/75/90% of each game, and
// measures how far each estimator setting is from the final area difference.
// Compares the wall-aware estimate with a plain distance-based one.
import { AREA_PARAMS, estimateArea, type AreaParams } from '../src/ai/bot';
import { loadBotAt } from './lib/loadBot';
import type { GameState, Player, RulesetId } from '../src/engine/types';
import { GameServer } from '../src/server/GameServer';

type Ground = GameState['grid'][0];
const games = Number(process.argv[2] ?? 12);
const rank = await loadBotAt(process.argv[3] ?? 'HEAD');
const fracs = [0.5, 0.75, 0.9];
const samples: { ground: Ground; frac: number; actual: number }[] = [];
for (const ruleset of ['REVISED', 'CLASSIC'] as RulesetId[]) {
  for (let g = 0; g < games; g++) {
    const s = new GameServer('SYMMETRIC', { ruleset });
    const grounds: Ground[] = [];
    let n = 0;
    while (!s.isGameOver && n < 400) {
      grounds.push(s.snapshot().state.grid[0]);
      const p = s.activePlayer;
      if (!rank(s.view(p), 3000 + g * 17 + n).some(({ action }) => s.submit(p, action).ok)) s.submit(p, { type: 'PASS' });
      n++;
    }
    const r = s.gameOver();
    if (!r) continue;
    const actual = r.score.control.BLACK - r.score.control.WHITE;
    for (const frac of fracs) samples.push({ ground: grounds[Math.floor(grounds.length * frac)], frac, actual });
  }
}

/** Plain estimate: influence by Manhattan distance, ignoring walls. */
function manhattan(ground: Ground, me: Player, p: AreaParams): number {
  const N = ground.length;
  const map = new Float64Array(N * N);
  const reach = p.influence.length - 1;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const s = ground[y][x];
    if (!s || s.jammedTurnsRemaining > 0) continue;
    const sign = s.owner === me ? 1 : -1;
    for (let yy = Math.max(0, y - reach); yy <= Math.min(N - 1, y + reach); yy++)
      for (let xx = Math.max(0, x - reach); xx <= Math.min(N - 1, x + reach); xx++) {
        const d = Math.abs(xx - x) + Math.abs(yy - y);
        if (d > 0 && d <= reach) map[yy * N + xx] += sign * p.influence[d];
      }
  }
  let score = 0;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const s = ground[y][x];
    if (s) score += s.owner === me ? 1 : -1;
    else if (map[y * N + x] >= p.owned) score++;
    else if (map[y * N + x] <= -p.owned) score--;
  }
  return score;
}

function evaluate(est: (g: Ground) => number) {
  const byFrac = fracs.map((f) => {
    const xs = samples.filter((s) => s.frac === f).map((s) => Math.abs(est(s.ground) - s.actual));
    return xs.reduce((a, b) => a + b, 0) / xs.length;
  });
  return { byFrac, mean: byFrac.reduce((a, b) => a + b, 0) / byFrac.length };
}

const profiles = [
  [0, 1, 0.45, 0.2, 0.08],
  [0, 1, 0.6, 0.35, 0.2],
  [0, 1, 0.7, 0.5, 0.3, 0.15],
  [0, 1, 0.5, 0.25, 0.12, 0.06],
  [0, 1, 0.8, 0.6, 0.4, 0.25, 0.1],
];
const owneds = [0.7, 0.9, 1.2, 1.5, 2, 3];
const caps = [0, 1 / 3, 1];

const fmt = (r: { byFrac: number[]; mean: number }) =>
  `mean ${r.mean.toFixed(1)}  (50%: ${r.byFrac[0].toFixed(1)}, 75%: ${r.byFrac[1].toFixed(1)}, 90%: ${r.byFrac[2].toFixed(1)})`;
const rows: { name: string; r: ReturnType<typeof evaluate> }[] = [];
for (const influence of profiles) for (const owned of owneds) {
  const p = { influence, owned, regionCap: 0 };
  rows.push({ name: `plain  ${JSON.stringify(influence)} owned ${owned}`, r: evaluate((g) => manhattan(g, 'BLACK', p)) });
  for (const regionCap of caps) {
    const q = { influence, owned, regionCap };
    rows.push({ name: `walls  ${JSON.stringify(influence)} owned ${owned} cap ${regionCap.toFixed(2)}`, r: evaluate((g) => estimateArea(g, 'BLACK', q).score) });
  }
}
rows.sort((a, b) => a.r.mean - b.r.mean);
console.log(`${samples.length} positions\n`);
console.log('current plain   ', fmt(evaluate((g) => manhattan(g, 'BLACK', AREA_PARAMS))));
console.log('current walls   ', fmt(evaluate((g) => estimateArea(g, 'BLACK').score)));
console.log('\nbest settings:');
for (const row of rows.slice(0, 8)) console.log(`${row.name.padEnd(62)} ${fmt(row.r)}`);
const bestPlain = rows.find((r) => r.name.startsWith('plain'))!;
console.log(`\nbest plain: ${bestPlain.name}  ${fmt(bestPlain.r)}`);
