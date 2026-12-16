// Authoritative game host. Owns the full GameState and only ever hands out
// per-player sanitized views and events. In the browser prototype this runs
// in-process, but the UI talks to it exclusively through this interface, so it
// can be moved behind a network boundary unchanged.

import {
  applyAction,
  calculateScore,
  createInitialState,
  sanitizeEventsForPlayer,
  sanitizeStateForPlayer,
  type InitOptions,
} from '../engine/engine';
import type { GameAction, GameEvent, GameMode, GameState, MoveError, Player, PlayerView, ScoreResult } from '../engine/types';

export type SubmitError = MoveError | 'NOT_YOUR_TURN';

export interface SubmitResult {
  ok: boolean;
  error?: SubmitError;
  /** Events from this action, already sanitized for the submitting player. */
  events: GameEvent[];
}

interface LogEntry {
  turn: number;
  player: Player;
  action: GameAction;
  events: GameEvent[]; // unsanitized; never leaves the server
}

/** A log line as one player is allowed to see it. */
export interface VisibleLogEntry {
  turn: number;
  player: Player;
  events: GameEvent[];
  /** True when the acting player's move left no trace the viewer can see. */
  covert: boolean;
}

export interface ServerSnapshot {
  state: GameState;
  log: LogEntry[];
}

export interface GameOverReport {
  winner: Player | 'DRAW';
  score: ScoreResult;
  /** Full board, hidden stones included — only released once the game is over. */
  finalState: GameState;
}

export class GameServer {
  private state: GameState;
  private log: LogEntry[];

  constructor(mode: GameMode, opts: InitOptions = {}) {
    this.state = createInitialState(mode, opts);
    this.log = [];
  }

  static restore(snap: ServerSnapshot): GameServer {
    const s = new GameServer(snap.state.mode);
    s.state = snap.state;
    s.log = snap.log;
    return s;
  }

  snapshot(): ServerSnapshot {
    return JSON.parse(JSON.stringify({ state: this.state, log: this.log })) as ServerSnapshot;
  }

  get activePlayer(): Player {
    return this.state.activePlayer;
  }

  get isGameOver(): boolean {
    return this.state.isGameOver;
  }

  view(player: Player): PlayerView {
    return sanitizeStateForPlayer(this.state, player);
  }

  submit(player: Player, action: GameAction): SubmitResult {
    if (!this.state.isGameOver && player !== this.state.activePlayer) {
      return { ok: false, error: 'NOT_YOUR_TURN', events: [] };
    }
    const r = applyAction(this.state, action);
    if (!r.valid) return { ok: false, error: r.error, events: [] };
    this.log.push({ turn: this.state.turn, player, action, events: r.events });
    this.state = r.nextState;
    return { ok: true, events: sanitizeEventsForPlayer(r.events, player) };
  }

  logFor(viewer: Player): VisibleLogEntry[] {
    return this.log.map((e) => {
      const events = this.state.isGameOver ? e.events : sanitizeEventsForPlayer(e.events, viewer);
      const visibleAct = events.some((ev) => ev.type === 'PLACED' || ev.type === 'PASS' || ev.type === 'STEALTH_REVEALED');
      return { turn: e.turn, player: e.player, events, covert: e.player !== viewer && !visibleAct };
    });
  }

  gameOver(): GameOverReport | null {
    if (!this.state.isGameOver || !this.state.winner) return null;
    return {
      winner: this.state.winner,
      score: calculateScore(this.state),
      finalState: JSON.parse(JSON.stringify(this.state)) as GameState,
    };
  }
}
