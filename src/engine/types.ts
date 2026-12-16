// Core data structures for the Modern Go rules engine.
// Pure types only — no runtime dependencies.

export type Player = 'BLACK' | 'WHITE';
export type Layer = 0 | 1 | 2;
export type Visibility = 'PUBLIC' | 'CLOAKED';
export type GameMode = 'SYMMETRIC' | 'ASYMMETRIC';
export type Faction = 'NEAR_PEER' | 'SUPERPOWER' | 'INSURGENT';

export interface Stone {
  id: string;
  owner: Player;
  layer: Layer;
  visibility: Visibility;
  jammedTurnsRemaining: number; // Layer 0 only; >0 severs group connectivity
  ttl: number | null; // Layer 1 Orbital fuel timer; null = permanent
  placedAtTurn: number;
}

export type GameAction =
  | { type: 'PLACE_STONE'; layer: Layer; x: number; y: number; cloaked?: boolean }
  | { type: 'PASS' };

export type GameEventType =
  | 'PLACED'
  | 'CAPTURED'
  | 'STEALTH_REVEALED'
  | 'JAMMED'
  | 'ORBITAL_EXPIRED'
  | 'NODE_INCOME'
  | 'PASS'
  | 'GAME_OVER';

export interface GameEvent {
  type: GameEventType;
  payload: Record<string, unknown>;
  /**
   * If set, the event concerns hidden information and may only be delivered
   * to this player. Use `sanitizeEventsForPlayer` before broadcasting.
   */
  privateTo?: Player;
}

export interface GameState {
  boardSize: number;
  mode: GameMode;
  turn: number; // 1-based ply counter: the number of the ply about to be played
  maxTurns: number | null;
  activePlayer: Player;
  consecutivePasses: number;
  resources: Record<Player, number>;
  prisoners: Record<Player, number>;
  // Indexed as [layer][y][x]
  grid: (Stone | null)[][][];
  resourceNodes: { x: number; y: number }[];
  positionHashes: string[]; // Positional superko history (Layer 0 occupancy, server-side only)
  isGameOver: boolean;
  winner: Player | 'DRAW' | null;
}

export type MoveError =
  | 'GAME_OVER'
  | 'OUT_OF_BOUNDS'
  | 'INVALID_LAYER'
  | 'INVALID_CLOAK_LAYER'
  | 'OCCUPIED'
  | 'INSUFFICIENT_RESOURCES'
  | 'CLOAK_DENIED_BY_ORBITAL'
  | 'SUICIDE_MOVE'
  | 'SUPERKO_VIOLATION';

export interface MoveResult {
  valid: boolean;
  error?: MoveError;
  nextState: GameState;
  events: GameEvent[];
}

/** A per-player view of the game with hidden information removed. */
export interface PlayerView extends Omit<GameState, 'positionHashes'> {
  viewer: Player;
  positionHashes: never[];
}

export interface PlayerScore {
  territory: number;
  stones: number;
  prisoners: number;
  total: number;
}

export interface ScoreResult {
  BLACK: PlayerScore;
  WHITE: PlayerScore;
  /** Layer 0 intersections controlled (stones + territory), used for the ASYMMETRIC objective. */
  control: Record<Player, number>;
}

export interface Point {
  x: number;
  y: number;
}
