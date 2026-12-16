import { factionOf } from '../engine/engine';
import type { GameAction, GameEvent, GameMode, Layer, Player } from '../engine/types';
import type { SubmitError } from '../server/GameServer';

export type Tool = 'ground' | 'stealth' | 'orbital' | 'cyber';

export const TOOLS: { id: Tool; key: string; name: string; blurb: string }[] = [
  { id: 'ground', key: '1', name: 'Ground', blurb: 'Public stone. Captures and territory work as in Go.' },
  { id: 'stealth', key: '2', name: 'Stealth', blurb: 'Hidden from your opponent until bumped, swept or exposed.' },
  { id: 'orbital', key: '3', name: 'Orbital', blurb: 'Reveals hidden stones in a 3×3 zone and taxes enemy placements there for 8 turns.' },
  { id: 'cyber', key: '4', name: 'Cyber pulse', blurb: 'Jams enemy stones in a + shape: they stand alone for 2 turns.' },
];

export function toolAction(tool: Tool, x: number, y: number): Extract<GameAction, { type: 'PLACE_STONE' }> {
  const layer: Layer = tool === 'orbital' ? 1 : tool === 'cyber' ? 2 : 0;
  return { type: 'PLACE_STONE', layer, x, y, cloaked: tool === 'stealth' };
}

const COLS = 'ABCDEFGHJKLMNOPQRST';
export const colLabel = (x: number) => COLS[x] ?? String(x);
export const coord = (x: number, y: number) => `${colLabel(x)}${y + 1}`;

export const playerName = (p: Player) => (p === 'BLACK' ? 'Black' : 'White');

export function factionName(mode: GameMode, p: Player): string {
  const f = factionOf({ mode }, p);
  return f === 'SUPERPOWER' ? 'Superpower' : f === 'INSURGENT' ? 'Insurgent' : 'Near-peer';
}

export const ERROR_TEXT: Record<SubmitError, string> = {
  GAME_OVER: 'The game is over.',
  NOT_YOUR_TURN: 'It is not your turn.',
  OUT_OF_BOUNDS: 'That point is off the board.',
  INVALID_LAYER: 'Unknown layer.',
  INVALID_CLOAK_LAYER: 'Only ground stones can be cloaked.',
  OCCUPIED: 'That point is already taken on this layer.',
  INSUFFICIENT_RESOURCES: 'Not enough resources for that.',
  CLOAK_DENIED_BY_ORBITAL: 'Enemy orbital overwatch covers that point — stealth is impossible there.',
  SUICIDE_MOVE: 'Suicide: that stone (or its group) would have no liberties.',
  SUPERKO_VIOLATION: 'Superko: that would repeat an earlier board position.',
  KO_VIOLATION: 'Ko: you cannot retake immediately. Play elsewhere first.',
  CYBER_COOLDOWN: 'Your cyber pulse is still recharging.',
};

const LAYER_NAME = ['ground stone', 'orbital', 'cyber pulse'];
const CAUSE: Record<string, string> = {
  BUMP: 'bumped into',
  ORBITAL: 'swept by orbital',
  ADJACENT_CAPTURE: 'exposed by a nearby capture',
};

export function describeEvent(e: GameEvent): string | null {
  const p = e.payload as Record<string, any>;
  switch (e.type) {
    case 'PLACED':
      return `${playerName(p.owner)} ${p.cloaked ? 'hidden stone' : LAYER_NAME[p.layer]} at ${coord(p.x, p.y)} (−${p.cost})`;
    case 'CAPTURED':
      return `${playerName(p.owner)} lost ${p.count} stone${p.count === 1 ? '' : 's'}`;
    case 'STEALTH_REVEALED':
      return `Hidden ${playerName(p.owner)} stone at ${coord(p.x, p.y)} ${CAUSE[p.cause] ?? 'revealed'}`;
    case 'JAMMED':
      return `${playerName(p.owner)} stone at ${coord(p.x, p.y)} jammed`;
    case 'ORBITAL_EXPIRED':
      return `${playerName(p.owner)} orbital over ${coord(p.x, p.y)} burned out`;
    case 'ORBITAL_DESTROYED':
      return `${playerName(p.owner)} orbital over ${coord(p.x, p.y)} shot down`;
    case 'NODE_INCOME':
      return `${playerName(p.player)} +${p.amount} from resource nodes`;
    case 'PASS':
      return `${playerName(p.player)} passed`;
    case 'GAME_OVER':
      return p.winner === 'DRAW' ? 'Game over — draw' : `Game over — ${playerName(p.winner)} wins`;
    default:
      return null;
  }
}
