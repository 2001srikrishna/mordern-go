# Modern Go

A multi-domain variant of Go: public and hidden ground stones, orbital
overwatch that reveals and taxes an area, cyber pulses that jam enemy stones
apart, and a resource budget. Symmetric play or Superpower vs Insurgent, local
pass-and-play or against a heuristic computer opponent.

The original design brief is in [`HANDOFF.md`](HANDOFF.md).

## Run it

```sh
npm install
npm run dev        # play in the browser (Vite)
npm test           # engine, server, revised-rules and bot tests
npm run typecheck  # engine/server/AI compile with no DOM or Node libs
npm run build      # one self-contained dist/index.html
npm run simulate   # bot-vs-bot balance run: npm run simulate -- 20
npm run compare    # current bot vs the bot at a git ref: npm run compare -- HEAD~1 10 SYMMETRIC
npm run tune-area  # grid-search the area estimate against final scores: npm run tune-area -- 16 HEAD
```

## Layout

| Path | What it is |
| --- | --- |
| `src/engine/` | Pure, deterministic rules engine: `(state, action) => MoveResult`. No DOM, network or `Math.random`. |
| `src/engine/constants.ts` | Every balance number, including the `RULES` table for both rulesets. |
| `src/server/GameServer.ts` | Authoritative host. Owns the full state and hands out only per-player sanitized views and events. |
| `src/ai/` | Heuristic bot: 1-ply scoring with a 2-ply check against capturing replies (stones and cyber pulses), plus a wall-aware area estimate (influence spreads by flood fill and stops at enemy and jammed stones; small regions enclosed by one colour count as owned) that takes over in the endgame. Plays from its sanitized view only, so it is bound by the same fog of war. |
| `src/ui/` | React + Tailwind prototype. Talks to the game only through `GameServer`. |
| `tests/` | Vitest suites. |
| `scripts/simulate.ts` | Bot-vs-bot simulation across rulesets and modes. |
| `scripts/compare.ts` | Head-to-head of the current bot against any earlier version, for tuning. |
| `scripts/tune-area.ts` | Measures how well the area estimate predicts the final score, over a grid of parameters, on positions from a fixed bot version. |

## Rulesets

**Classic** implements `HANDOFF.md` as written. Where the spec was ambiguous
or self-contradictory, the engine:

- hashes hidden stones too for superko (otherwise every hidden placement would
  look like a repetition);
- runs end-of-turn upkeep (jam decay, orbital fuel, node income) after every
  turn-ending action, including passes and bumps;
- counts `turn` in plies, with the asymmetric deadline at 60 rounds (120 plies);
- checks the asymmetric objective only at the deadline or on a double pass;
- treats jammed stones as inert walls for territory.

**Revised** keeps the same game but fixes problems found in design review and
bot-vs-bot simulation:

| Change | Why |
| --- | --- |
| Budgets 50/50 (symmetric), 70/45 (asymmetric); nodes pay +1 per *two* held | With +1 per node per turn, players finished games with 250+ unspent resources: the economy didn't matter. |
| Cyber has a 3-own-turn cooldown | Without it, pulses every turn dominated play. |
| A boxed-in jammed stone dies on the attacker's *next* move, not instantly | Gives the victim one turn to respond; keeps Go's shape logic meaningful. |
| Cyber shoots down enemy satellites in its footprint | Orbitals had no counter. |
| Pure area scoring (no prisoners), 6.5 komi for White | Area + prisoners counted captures twice; bots won 8/8 decided games as Black without komi. |
| Simple ko instead of positional superko | Superko checks against a history that includes hidden stones, so rejections leak information. |
| Opponent treasury and node income hidden | Spending 2 vs 1 revealed every cloaked placement. |
| Resource nodes on the side midpoints + centre | In Classic the Superpower's start stones sit on 4 nodes (+4/turn from move one). |
| Superpower wins by holding 3 of 5 nodes at round 60 | "60% of the board" was unreachable in simulation, and area estimates are degenerate mid-game. |

## Information hiding

Hidden stones are removed on the server side (`sanitizeStateForPlayer`), never
by the UI. Events that concern hidden information carry `privateTo` and are
filtered by `sanitizeEventsForPlayer`. Known, accepted leaks: suicide errors
treat enemy hidden stones as occupied (as the spec requires), and in Classic the
superko check and public resource totals can hint at hidden stones.
