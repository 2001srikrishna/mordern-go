import type { GameMode, Player, Point } from './types';

export const DEFAULT_BOARD_SIZE = 13;
export const NUM_LAYERS = 3;

export const LAYER_GROUND = 0 as const;
export const LAYER_ORBITAL = 1 as const;
export const LAYER_CYBER = 2 as const;

export const ORBITAL_TTL = 8;
export const JAM_DURATION = 2;

export const COST = {
  GROUND: 1,
  ORBITAL_SURCHARGE: 1,
  CLOAKED: 2,
  CLOAKED_INSURGENT: 1,
  ORBITAL: 3,
  CYBER: 3,
  PASS: 0,
} as const;

export const STARTING_RESOURCES: Record<GameMode, Record<Player, number>> = {
  SYMMETRIC: { BLACK: 100, WHITE: 100 },
  ASYMMETRIC: { BLACK: 120, WHITE: 75 },
};

export const NODE_INCOME = 1;
export const NODE_SURROUND_THRESHOLD = 3;

/** 60 rounds = 120 plies (60 moves per side). `turn` counts plies. */
export const ASYMMETRIC_MAX_TURNS = 120;
export const ASYMMETRIC_CONTROL_FRACTION = 0.6;

/** Offset of the corner star points / resource nodes from the edge. */
export function starOffset(boardSize: number): number {
  return boardSize >= 13 ? 3 : 2;
}

/** Four corner star points (also the ASYMMETRIC pre-placed Superpower stones). */
export function cornerStarPoints(boardSize: number): Point[] {
  const o = starOffset(boardSize);
  const f = boardSize - 1 - o;
  return [
    { x: o, y: o },
    { x: f, y: o },
    { x: o, y: f },
    { x: f, y: f },
  ];
}

/** Resource nodes: four corner star points + center. On 13x13: (3,3),(9,3),(3,9),(9,9),(6,6). */
export function defaultResourceNodes(boardSize: number): Point[] {
  const c = Math.floor(boardSize / 2);
  return [...cornerStarPoints(boardSize), { x: c, y: c }];
}

/** Intersections BLACK must control in ASYMMETRIC mode (>= 102 on 13x13). */
export function asymmetricControlTarget(boardSize: number): number {
  return Math.ceil(boardSize * boardSize * ASYMMETRIC_CONTROL_FRACTION);
}

export const ORTHOGONAL: readonly Point[] = [
  { x: 1, y: 0 },
  { x: -1, y: 0 },
  { x: 0, y: 1 },
  { x: 0, y: -1 },
];
