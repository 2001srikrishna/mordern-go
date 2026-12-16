# HANDOFF.md — Modern Go (Multi-Domain Asymmetric Strategy Engine)

> **Target Audience:** AI Coding Agents (Claude Code, OpenAI Codex, Cursor) & Systems Engineers  
> **Objective:** Implement a deterministic, server-authoritative rules engine, state sanitizer, and interactive UI prototype for **Modern Go**—a multi-domain adaptation of *Weiqi* incorporating layered warfare (Ground, Orbital, Cyber), Fog of War, resource attrition, and asymmetric factions.

---

## 1. Project Overview & Architectural Invariants

Traditional Go simulates classical 2D territorial warfare under perfect information. **Modern Go** upgrades the state space to a 3-layer tensor ($3 \times N \times N$) with incomplete information and economic constraints.

### Strict Architectural Invariants (DO NOT VIOLATE)
1. **Pure Deterministic Rules Engine:** The core engine (`src/engine/`) MUST have zero UI, DOM, network, or `Math.random()` dependencies. All state transitions must follow `(state, action) => NextStateResult`.
2. **Server-Authoritative Information Hiding:** Hidden (`CLOAKED`) stones MUST be stripped via a sanitization boundary before state reaches any client/renderer. Never rely on CSS/UI hiding to enforce Fog of War.
3. **Immutable State Transitions:** Every move produces a new `GameState` snapshot (enabling undo, replay serialization, and MCTS tree search).
4. **Canonical Coordinate System:** Use 0-indexed `(x, y)` where `x` is column (`0..N-1`, left-to-right) and `y` is row (`0..N-1`, top-to-bottom). Grid indexing is strictly `grid[layer][y][x]`.

---

## 2. Domain Rules & Edge-Case Resolution

To eliminate ambiguity during implementation, the following rules resolve all edge cases:

### 2.1 Board Topology (`3 x N x N`, default `N = 13`)
* **Layer `0` (Ground):** Primary territorial layer. Standard Go capture and territory scoring rules apply, modified by Layer 1 and Layer 2 effects.
* **Layer `1` (Orbital / Air Overwatch):**
  * **Placement:** Can be placed on any empty Layer `1` coordinate.
  * **Lifespan:** Orbital units have a finite fuel/orbit duration of **`8` turns** (`ttl = 8`, decremented at end of owner's turn; removed when `ttl === 0`). They cannot be captured via liberties.
  * **Projection (`3x3` Zone):** Covers `(x + dx, y + dy)` for `dx, dy ∈ {-1, 0, 1}` on Layer `0`:
    1. Immediately and continuously reveals any enemy `CLOAKED` stones inside the zone.
    2. Imposes a **`+1` Resource Surcharge** on enemy Ground placements inside the zone (unless the enemy has an orthogonal friendly Ground stone adjacent to the target acting as local AA/cover, or the enemy is playing the `INSURGENT` faction).
* **Layer `2` (Cyber / Electronic Warfare):**
  * **Placement:** Single-use tactical pulse placed on an empty Layer `2` coordinate `(x, y)` (consumed at the end of the turn after triggering).
  * **Effect (`Liberty Jamming`):** Targets `(x, y)` and its 4 orthogonal neighbors on Layer `0`. Any enemy Ground stone on those coordinates receives `jammedTurnsRemaining = 2`.
  * **Jamming Mechanics:** While `jammedTurnsRemaining > 0`, a stone:
    * **Cannot connect** to adjacent friendly stones to form chains/groups.
    * Is evaluated as an **isolated single-stone group** during liberty checks (if its 4 orthogonal neighbors are occupied/off-board, it is immediately captured!).
    * Cannot contribute to eye formation or Resource Node control.

### 2.2 Economy & Resource Attrition
* Players start with a finite resource pool (`R = 100` in Symmetric mode).
* **Action Costs:**
  * `PLACE_GROUND` (Public): `1` resource (+`1` if inside enemy Orbital `3x3` denial zone)
  * `PLACE_CLOAKED` (Stealth Ground): `2` resources (`1` for `INSURGENT` faction; cannot be placed inside active enemy Orbital `3x3` zone)
  * `PLACE_ORBITAL` (Layer `1`): `3` resources
  * `PLACE_CYBER` (Layer `2`): `3` resources
  * `PASS`: `0` resources
* **Resource Nodes:** Fixed coordinates on Layer `0` (on `13x13`: `(3,3), (9,3), (3,9), (9,9), (6,6)`).
  * At the end of a player's turn, if they occupy **at least 3 of the 4 orthogonal intersections** around an unoccupied Resource Node (or occupy the node itself with an unjammed stone), they gain **`+1` resource**.

### 2.3 Fog of War & Collision Resolution
* A `CLOAKED` stone is invisible to the opponent until revealed.
* **Collision Rule (The "Bump"):** If Player A attempts `PLACE_GROUND` or `PLACE_CLOAKED` at `(x, y)` on Layer `0` where Player B has a `CLOAKED` stone:
  1. Player A's placement is **aborted** (no stone placed).
  2. Player A's resource cost is **refunded**.
  3. Player B's stone at `(x, y)` flips to `visibility = 'PUBLIC'`.
  4. An event `{ type: 'STEALTH_REVEALED', x, y, owner: PlayerB }` is emitted.
  5. Player A's turn **ends** (tempo lost to reconnaissance bump).
* **Other Reveal Triggers:**
  * Enemy places an Orbital unit covering `(x, y)`.
  * A friendly stone orthogonal to the `CLOAKED` stone is captured.

### 2.4 Faction Modes
1. **`SYMMETRIC` (Near-Peer):**
   * Both players start with `R = 100`, empty board.
   * Ends after **2 consecutive passes** OR when both players have `0` resources and pass.
   * Score = `Unjammed Territory + Alive Stones (Area/Chinese Scoring) + Prisoners`.
2. **`ASYMMETRIC` (Superpower vs. Insurgent):**
   * **`BLACK` (Superpower):** Starts with `R = 120`, 4 pre-placed Ground stones on star points, and 1 Orbital unit at `(6,6)`. Must control **$\ge 60\%$ of Layer `0` intersections** (`>= 102` on `13x13`) by **Turn 60**.
   * **`WHITE` (Insurgent):** Starts with `R = 75`, 0 stones. Ignores Orbital placement surcharges; `PLACE_CLOAKED` costs `1` instead of `2`. Wins if `BLACK` fails to reach `60%` by Turn 60.

---

## 3. Data Structures & Interfaces (`src/engine/types.ts`)

```typescript
export type Player = 'BLACK' | 'WHITE';
export type Layer = 0 | 1 | 2;
export type Visibility = 'PUBLIC' | 'CLOAKED';
export type GameMode = 'SYMMETRIC' | 'ASYMMETRIC';

export interface Stone {
  id: string;
  owner: Player;
  layer: Layer;
  visibility: Visibility;
  jammedTurnsRemaining: number; // Layer 0 only; >0 severs group connectivity
  ttl: number | null;           // Layer 1 Orbital fuel timer; null = permanent
  placedAtTurn: number;
}

export type GameAction =
  | { type: 'PLACE_STONE'; layer: Layer; x: number; y: number; cloaked?: boolean }
  | { type: 'PASS' };

export interface GameEvent {
  type: 'PLACED' | 'CAPTURED' | 'STEALTH_REVEALED' | 'JAMMED' | 'ORBITAL_EXPIRED' | 'NODE_INCOME' | 'PASS';
  payload: Record<string, unknown>;
}

export interface GameState {
  boardSize: number;
  mode: GameMode;
  turn: number;
  maxTurns: number | null;
  activePlayer: Player;
  consecutivePasses: number;
  resources: Record<Player, number>;
  prisoners: Record<Player, number>;
  // Indexed as [layer][y][x]
  grid: (Stone | null)[][][];
  resourceNodes: { x: number; y: number }[];
  positionHashes: string[]; // Positional Superko tracking (Layer 0 public state)
  isGameOver: boolean;
  winner: Player | 'DRAW' | null;
}

export interface MoveResult {
  valid: boolean;
  error?: string;
  nextState: GameState;
  events: GameEvent[];
}
```

---

## 4. Core Engine Execution Pipeline (`applyAction`)

When `applyAction(state: GameState, action: GameAction): MoveResult` is invoked, execute these steps in exact order:

1. **Pre-Validation:**
   * Reject if `state.isGameOver`.
   * If `action.type === 'PASS'`, increment `consecutivePasses`, switch `activePlayer`, check end-of-game conditions, and return.
   * Validate `(x, y)` bounds (`0 <= x, y < boardSize`) and `layer ∈ {0, 1, 2}`.
   * Check if `grid[layer][y][x]` is already occupied by a **PUBLIC** stone (or any stone on Layer `1`/`2`). If so, return `{ valid: false, error: 'OCCUPIED' }`.
2. **Cost Calculation & Affordability Check:**
   * Compute dynamic cost (accounting for Layer `1` enemy denial zones and `ASYMMETRIC` faction discounts).
   * If `state.resources[activePlayer] < cost`, return `{ valid: false, error: 'INSUFFICIENT_RESOURCES' }`.
3. **Fog of War Collision Check (Layer `0` only):**
   * If `layer === 0` and `grid[0][y][x]` contains an opponent stone with `visibility === 'CLOAKED'`:
     * Clone state, set `stone.visibility = 'PUBLIC'`, emit `STEALTH_REVEALED`, reset `consecutivePasses = 0`, advance turn (`turn++`, swap `activePlayer`), and return `{ valid: true }`. (Do NOT deduct resources).
4. **Placement & Layer Effects:**
   * Deduct `cost` from `resources[activePlayer]`.
   * Insert new `Stone` into `grid[layer][y][x]`.
   * **If `layer === 1` (Orbital):** Scan `3x3` footprint on Layer `0`; flip any opponent `CLOAKED` stones to `PUBLIC` and emit `STEALTH_REVEALED`.
   * **If `layer === 2` (Cyber):** Scan `(x, y)` + orthogonal neighbors on Layer `0`; set `jammedTurnsRemaining = 2` on all opponent stones, emit `JAMMED`, then immediately remove the Layer `2` stone (single-use pulse).
5. **Group & Liberty Resolution (Layer `0`):**
   * Run BFS/Flood-Fill over Layer `0` to partition stones into connected components.
   * **CRITICAL RULE:** Two orthogonal same-color stones belong to the same component **if and only if BOTH have `jammedTurnsRemaining === 0`**. Any stone with `jammedTurnsRemaining > 0` forms a singleton component of size `1`.
   * Calculate liberties (count of orthogonal empty intersections on Layer `0`; note that an enemy `CLOAKED` stone counts as **occupied**, NOT a liberty!).
   * **Capture Opponent First:** Remove all opponent components with `0` liberties, increment `prisoners[activePlayer]`, and reveal any friendly `CLOAKED` stones orthogonal to captured stones.
   * **Suicide Check:** Re-evaluate active player components. If any active player component has `0` liberties, **rollback** and return `{ valid: false, error: 'SUICIDE_MOVE' }`.
6. **Superko Check:**
   * Compute canonical hash of Layer `0` stone owners/positions. If hash exists in `positionHashes`, rollback and return `{ valid: false, error: 'SUPERKO_VIOLATION' }`.
7. **End-of-Turn Maintenance:**
   * Decrement `jammedTurnsRemaining` (min `0`) on all Layer `0` stones belonging to the *opponent* (so jamming lasts through the opponent's full upcoming turn).
   * Decrement `ttl` on all Layer `1` Orbital stones belonging to `activePlayer`; remove if `ttl === 0` and emit `ORBITAL_EXPIRED`.
   * Evaluate `resourceNodes` control and award `+1` resource per controlled node to `activePlayer`.
   * Check win conditions (`maxTurns` reached or double-pass).

---

## 5. Phased Implementation Plan & Acceptance Criteria

### Phase 1: Deterministic Engine & Unit Test Suite
* **Files to Create:**
  * `src/engine/types.ts`
  * `src/engine/constants.ts`
  * `src/engine/board.ts` (BFS liberty solver, jamming partitioner, Zobrist/string hashing)
  * `src/engine/engine.ts` (`createInitialState`, `applyAction`, `sanitizeStateForPlayer`, `calculateScore`)
  * `tests/engine.test.ts`
* **Mandatory Unit Tests (Must Pass Before Phase 2):**
  1. *Standard Capture & Snapback:* Basic 4-liberty capture works identically to classic Go.
  2. *Cyber Jamming Cut:* A chain of 5 stones with 2 shared liberties has its middle bridge stone jammed via Layer `2`; the jammed stone immediately drops to 0 liberties and is captured, splitting the chain.
  3. *Stealth Bump:* Player A places a `CLOAKED` stone at `(4,4)`. Player B attempts to place at `(4,4)`. Verify Player B keeps their resources, `(4,4)` becomes `PUBLIC`, and turn passes to Player A.
  4. *Orbital Reveal & Surcharge:* Player A places an Orbital stone at `(5,5)`. Verify a `CLOAKED` stone at `(6,6)` is revealed, and Player B pays `2` instead of `1` to place at `(4,5)`.
  5. *State Sanitization:* `sanitizeStateForPlayer(state, 'BLACK')` returns `null` for all `'WHITE'` stones where `visibility === 'CLOAKED'`.

### Phase 2: Interactive Web Prototype
* **Stack:** React + TypeScript + Tailwind CSS (or single-file HTML/Canvas prototype if standalone).
* **UI Requirements:**
  * Interactive `13x13` Go board SVG/Canvas with star points and highlighted Resource Nodes.
  * **Layer Selector:** Buttons/Hotkeys (`1`: Ground, `2`: Stealth Ground, `3`: Orbital `3x3`, `4`: Cyber Pulse).
  * **Visual Overlays:**
    * Translucent `3x3` tactical grid overlay for active Orbital units (with remaining `ttl` badge).
    * Animated red/amber interference ring around jammed stones (with `jammedTurnsRemaining` badge).
    * Translucent "ghost" stone rendering for the current player's own `CLOAKED` stones.
  * **HUD:** Live Resource counters, Prisoner counts, Turn counter, Faction objective tracker, and Event Log ticker.
  * **Local Hotseat / Pass-and-Play Privacy Curtain:** Optional "Pass Device" screen between turns in local 2-player mode so Player 1 doesn't see Player 2's cloaked stones.

### Phase 3: Heuristic Bot Opponent (Optional Extension)
* Implement a fast 1-ply / 2-ply heuristic evaluator (`src/ai/bot.ts`) scoring candidate moves by:
  * Capturing enemy stones (`+15 * count`)
  * Saving own stones in atari (`+12 * count`)
  * Controlling Resource Nodes (`+8`)
  * Using Cyber pulses only when an enemy stone has `<= 2` orthogonal liberties (`+18`)
  * Deploying Orbital overwatch over contested clusters (`+6`)

---

## 6. Agent Execution Prompt (Copy-Paste to Start)

> "Read `HANDOFF.md` carefully. Start with **Phase 1**: scaffold the TypeScript project structure (`src/engine/types.ts`, `src/engine/board.ts`, `src/engine/engine.ts`) adhering strictly to all invariants and edge-case rules in Sections 2–4. Write comprehensive unit tests in `tests/engine.test.ts` covering all 5 mandatory test cases, execute the test suite to verify 100% pass rate, and report back before starting Phase 2."