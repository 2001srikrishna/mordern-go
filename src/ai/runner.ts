import type { GameServer, SubmitResult } from '../server/GameServer';
import type { Player } from '../engine/types';
import { rankActions } from './bot';

/**
 * Let the bot take its turn through the server boundary. It walks its ranked
 * list and submits the first move the server accepts (e.g. skipping a move the
 * server rejects for repetition, which the bot cannot see).
 */
export function playBotTurn(server: GameServer, player: Player, seed = 1): SubmitResult {
  const ranked = rankActions(server.view(player), seed);
  for (const { action } of ranked) {
    const r = server.submit(player, action);
    if (r.ok) return r;
  }
  return server.submit(player, { type: 'PASS' });
}
