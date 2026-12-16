import type { GameMode, Player, Point, RulesetId } from './types';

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

/** Resource nodes on the middle of each side + centre (REVISED: off the Superpower's start stones). */
export function sideResourceNodes(boardSize: number): Point[] {
  const c = Math.floor(boardSize / 2);
  const o = starOffset(boardSize);
  const f = boardSize - 1 - o;
  return [
    { x: c, y: o },
    { x: o, y: c },
    { x: f, y: c },
    { x: c, y: f },
    { x: c, y: c },
  ];
}

// ---------------------------------------------------------------------------
// Rulesets: every balance knob in one place.
// ---------------------------------------------------------------------------

export interface RuleConfig {
  name: string;
  summary: string;
  startingResources: Record<GameMode, Record<Player, number>>;
  /** Own turns a player must wait between Cyber pulses (0 = no limit). */
  cyberCooldown: number;
  /** CLASSIC: a jammed, boxed-in stone dies the moment it is jammed. REVISED: its owner gets one turn to respond. */
  cyberCapturesImmediately: boolean;
  /** A Cyber pulse whose + footprint covers an enemy Orbital destroys it (anti-satellite). */
  cyberDestroysOrbitals: boolean;
  /** CLASSIC adds prisoners on top of area score (double counting); REVISED is pure area scoring. */
  scoreIncludesPrisoners: boolean;
  /** Repetition rule. Superko leaks hidden stones far more than simple ko. */
  ko: 'POSITIONAL_SUPERKO' | 'SIMPLE_KO';
  /** Hide the opponent's resource total (spending reveals cloaked moves otherwise). */
  hideOpponentResources: boolean;
  nodeLayout: 'STAR_POINTS' | 'SIDES';
  /** AREA_60: Black needs 60% of the board. NODES: Black needs to hold N resource nodes at the deadline. */
  asymmetricWin: 'AREA_60' | 'NODES';
  asymmetricNodesNeeded: number;
  /** PER_NODE: +1 per node each turn. PER_TWO_NODES: +1 per two nodes held (keeps budgets meaningful). */
  nodeIncome: 'PER_NODE' | 'PER_TWO_NODES';
  /** Points added to White's SYMMETRIC score to offset Black's first move (the .5 rules out draws). */
  komi: number;
}

export const RULES: Record<RulesetId, RuleConfig> = {
  CLASSIC: {
    name: 'Classic',
    summary: 'The rules exactly as specified in the handoff.',
    startingResources: STARTING_RESOURCES,
    cyberCooldown: 0,
    cyberCapturesImmediately: true,
    cyberDestroysOrbitals: false,
    scoreIncludesPrisoners: true,
    ko: 'POSITIONAL_SUPERKO',
    hideOpponentResources: false,
    nodeLayout: 'STAR_POINTS',
    asymmetricWin: 'AREA_60',
    asymmetricNodesNeeded: 0,
    nodeIncome: 'PER_NODE',
    komi: 0,
  },
  REVISED: {
    name: 'Revised',
    summary:
      'Tighter budgets and slower node income, Cyber on a 3-turn cooldown that no longer kills instantly but can shoot down satellites, pure area scoring with 6.5 komi, simple ko, hidden treasuries, side nodes, and a Superpower objective of holding 3 of 5 nodes.',
    startingResources: {
      SYMMETRIC: { BLACK: 50, WHITE: 50 },
      ASYMMETRIC: { BLACK: 70, WHITE: 45 },
    },
    cyberCooldown: 3,
    cyberCapturesImmediately: false,
    cyberDestroysOrbitals: true,
    scoreIncludesPrisoners: false,
    ko: 'SIMPLE_KO',
    hideOpponentResources: true,
    nodeLayout: 'SIDES',
    asymmetricWin: 'NODES',
    asymmetricNodesNeeded: 3,
    nodeIncome: 'PER_TWO_NODES',
    komi: 6.5,
  },
};
