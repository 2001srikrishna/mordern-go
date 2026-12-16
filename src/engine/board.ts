// Board geometry, group partitioning (with jamming), liberty solving and hashing.
// Pure functions over Layer 0 grids — no state mutation unless documented.

import { ORTHOGONAL } from './constants';
import type { Player, Point, Stone } from './types';

export type LayerGrid = (Stone | null)[][]; // [y][x]

export function inBounds(size: number, x: number, y: number): boolean {
  return Number.isInteger(x) && Number.isInteger(y) && x >= 0 && y >= 0 && x < size && y < size;
}

export function neighbors(size: number, x: number, y: number): Point[] {
  const out: Point[] = [];
  for (const d of ORTHOGONAL) {
    const nx = x + d.x;
    const ny = y + d.y;
    if (inBounds(size, nx, ny)) out.push({ x: nx, y: ny });
  }
  return out;
}

/** 3x3 footprint centred on (x, y), clipped to the board. */
export function footprint3x3(size: number, x: number, y: number): Point[] {
  const out: Point[] = [];
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      if (inBounds(size, x + dx, y + dy)) out.push({ x: x + dx, y: y + dy });
    }
  }
  return out;
}

export function isJammed(stone: Stone): boolean {
  return stone.jammedTurnsRemaining > 0;
}

export interface Group {
  owner: Player;
  stones: Point[];
  liberties: Point[];
}

/**
 * Partition Layer 0 into connected components.
 *
 * Two orthogonal same-colour stones are in the same component iff BOTH have
 * jammedTurnsRemaining === 0. A jammed stone is always a singleton.
 * Liberties are orthogonal EMPTY intersections; any stone (including an
 * enemy CLOAKED stone) counts as occupied.
 */
export function findGroups(ground: LayerGrid): Group[] {
  const size = ground.length;
  const seen: boolean[][] = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const groups: Group[] = [];

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const start = ground[y][x];
      if (!start || seen[y][x]) continue;

      const stones: Point[] = [];
      const libKeys = new Set<number>();
      const liberties: Point[] = [];
      const stack: Point[] = [{ x, y }];
      seen[y][x] = true;

      while (stack.length) {
        const p = stack.pop()!;
        stones.push(p);
        const cur = ground[p.y][p.x]!;
        for (const n of neighbors(size, p.x, p.y)) {
          const ns = ground[n.y][n.x];
          if (ns === null) {
            const k = n.y * size + n.x;
            if (!libKeys.has(k)) {
              libKeys.add(k);
              liberties.push(n);
            }
          } else if (
            !seen[n.y][n.x] &&
            ns.owner === cur.owner &&
            !isJammed(cur) &&
            !isJammed(ns)
          ) {
            seen[n.y][n.x] = true;
            stack.push(n);
          }
        }
      }
      groups.push({ owner: start.owner, stones, liberties });
    }
  }
  return groups;
}

/** The component containing (x, y), or null if empty. */
export function groupAt(ground: LayerGrid, x: number, y: number): Group | null {
  if (!ground[y][x]) return null;
  return findGroups(ground).find((g) => g.stones.some((p) => p.x === x && p.y === y)) ?? null;
}

/**
 * Canonical positional hash of Layer 0 occupancy (owners/positions only).
 * Exact string encoding — collision-free and deterministic (no random Zobrist table).
 * Includes CLOAKED stones: the engine is server-authoritative, and excluding
 * them would make every non-capturing cloaked placement a false repetition.
 */
export function hashGround(ground: LayerGrid): string {
  let s = '';
  for (const row of ground) {
    for (const cell of row) s += cell === null ? '.' : cell.owner === 'BLACK' ? 'B' : 'W';
  }
  return s;
}

/**
 * Area-scoring territory ("Unjammed Territory"). An empty region scores for a
 * player iff it borders at least one of that player's UNJAMMED stones and no
 * unjammed stone of the opponent. Jammed stones are inert walls: they neither
 * claim nor contest territory ("cannot contribute to eye formation").
 */
export function computeTerritory(ground: LayerGrid): Record<Player, number> {
  const size = ground.length;
  const seen: boolean[][] = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const result: Record<Player, number> = { BLACK: 0, WHITE: 0 };

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (ground[y][x] || seen[y][x]) continue;
      let count = 0;
      let touchesBlack = false;
      let touchesWhite = false;
      const stack: Point[] = [{ x, y }];
      seen[y][x] = true;
      while (stack.length) {
        const p = stack.pop()!;
        count++;
        for (const n of neighbors(size, p.x, p.y)) {
          const ns = ground[n.y][n.x];
          if (ns === null) {
            if (!seen[n.y][n.x]) {
              seen[n.y][n.x] = true;
              stack.push(n);
            }
          } else if (isJammed(ns)) {
            // inert wall
          } else if (ns.owner === 'BLACK') {
            touchesBlack = true;
          } else {
            touchesWhite = true;
          }
        }
      }
      if (touchesBlack && !touchesWhite) result.BLACK += count;
      else if (touchesWhite && !touchesBlack) result.WHITE += count;
      // otherwise neutral (dame, or bordered only by jammed stones)
    }
  }
  return result;
}
