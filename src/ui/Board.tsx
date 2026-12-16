import { useRef } from 'react';
import type { GameState, Player, Point, Stone } from '../engine/types';
import { colLabel, type Tool } from './format';

const C = 40; // cell size (SVG units)
const M = 34; // margin
const R = C * 0.46; // stone radius

export interface Preview {
  point: Point;
  tool: Tool;
  ok: boolean;
}

interface Props {
  /** A sanitized view (or the final full state once the game is over). */
  state: Pick<GameState, 'boardSize' | 'grid' | 'resourceNodes'>;
  viewer: Player | null; // null = omniscient (post-game reveal)
  nodeControl: (Player | null)[];
  preview: Preview | null;
  lastMove: Point | null;
  flashes: { x: number; y: number; kind: 'reveal' | 'jam' | 'capture' }[];
  interactive: boolean;
  onHover: (p: Point | null, touch: boolean) => void;
  onPick: (p: Point, touch: boolean) => void;
}

const px = (i: number) => M + i * C;

export function Board({ state, viewer, nodeControl, preview, lastMove, flashes, interactive, onHover, onPick }: Props) {
  const N = state.boardSize;
  const W = M * 2 + C * (N - 1);
  const svgRef = useRef<SVGSVGElement>(null);
  const ground = state.grid[0];
  const orbitals: Stone[] = state.grid[1].flat().filter((s): s is Stone => s !== null);
  const orbitalAt = (s: Stone) => {
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) if (state.grid[1][y][x] === s) return { x, y };
    return { x: 0, y: 0 };
  };

  const toPoint = (e: React.PointerEvent): Point | null => {
    const svg = svgRef.current;
    if (!svg) return null;
    const r = svg.getBoundingClientRect();
    const sx = ((e.clientX - r.left) / r.width) * W;
    const sy = ((e.clientY - r.top) / r.height) * W;
    const x = Math.round((sx - M) / C);
    const y = Math.round((sy - M) / C);
    return x >= 0 && y >= 0 && x < N && y < N ? { x, y } : null;
  };

  const lo = px(0) - C / 2;
  const hi = px(N - 1) + C / 2;
  const zoneRect = (x: number, y: number) => {
    const x0 = Math.max(lo, px(x - 1) - C / 2);
    const y0 = Math.max(lo, px(y - 1) - C / 2);
    const x1 = Math.min(hi, px(x + 1) + C / 2);
    const y1 = Math.min(hi, px(y + 1) + C / 2);
    return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
  };

  return (
    <svg
      ref={svgRef}
      viewBox={`0 0 ${W} ${W}`}
      className="block w-full h-auto select-none touch-manipulation"
      role="img"
      aria-label="Game board"
      onPointerMove={(e) => interactive && e.pointerType === 'mouse' && onHover(toPoint(e), false)}
      onPointerLeave={(e) => e.pointerType === 'mouse' && onHover(null, false)}
      onPointerUp={(e) => {
        if (!interactive) return;
        const p = toPoint(e);
        if (p) onPick(p, e.pointerType !== 'mouse');
      }}
    >
      <defs>
        <linearGradient id="wood" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="var(--wood-a)" />
          <stop offset="1" stopColor="var(--wood-b)" />
        </linearGradient>
        <radialGradient id="gB" cx="0.36" cy="0.32" r="0.75">
          <stop offset="0" stopColor="#5b5d63" />
          <stop offset="0.55" stopColor="#1d1e21" />
          <stop offset="1" stopColor="#050506" />
        </radialGradient>
        <radialGradient id="gW" cx="0.36" cy="0.32" r="0.8">
          <stop offset="0" stopColor="#ffffff" />
          <stop offset="0.7" stopColor="#e9e7e2" />
          <stop offset="1" stopColor="#bdb9b0" />
        </radialGradient>
        <pattern id="hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <line x1="0" y1="0" x2="0" y2="6" stroke="var(--orbital)" strokeWidth="1.4" strokeOpacity="0.35" />
        </pattern>
      </defs>

      {/* Board body */}
      <rect x="0" y="0" width={W} height={W} rx="14" fill="url(#wood)" />
      <rect x="3" y="3" width={W - 6} height={W - 6} rx="12" fill="none" stroke="#fff" strokeOpacity="0.18" strokeWidth="2" />

      {/* Grid */}
      <g stroke="var(--grid)" strokeOpacity="0.75" strokeWidth="1.2">
        {Array.from({ length: N }, (_, i) => (
          <g key={i}>
            <line x1={px(0)} y1={px(i)} x2={px(N - 1)} y2={px(i)} />
            <line x1={px(i)} y1={px(0)} x2={px(i)} y2={px(N - 1)} />
          </g>
        ))}
      </g>
      <rect x={px(0)} y={px(0)} width={px(N - 1) - px(0)} height={px(N - 1) - px(0)} fill="none" stroke="var(--grid)" strokeWidth="2" />

      {/* Coordinates */}
      <g fill="var(--grid)" fillOpacity="0.7" fontSize="11" fontFamily="Inter, sans-serif" textAnchor="middle">
        {Array.from({ length: N }, (_, i) => (
          <g key={i}>
            <text x={px(i)} y={M - 20}>{colLabel(i)}</text>
            <text x={px(i)} y={W - M + 28}>{colLabel(i)}</text>
            <text x={M - 22} y={px(i) + 4}>{i + 1}</text>
            <text x={W - M + 22} y={px(i) + 4}>{i + 1}</text>
          </g>
        ))}
      </g>

      {/* Resource nodes (also the star points) */}
      {state.resourceNodes.map((n, i) => {
        const ctl = nodeControl[i];
        const s = 9;
        return (
          <g key={i} transform={`translate(${px(n.x)} ${px(n.y)})`}>
            <rect x={-s} y={-s} width={s * 2} height={s * 2} transform="rotate(45)" rx="2"
              fill={ctl === 'BLACK' ? '#17181b' : ctl === 'WHITE' ? '#f6f5f2' : 'none'}
              fillOpacity={ctl ? 0.85 : 0}
              stroke="var(--grid)" strokeWidth="1.8" />
            <circle r="3.2" fill={ctl === 'BLACK' ? '#f6f5f2' : 'var(--grid)'} />
          </g>
        );
      })}

      {/* Orbital denial zones */}
      {orbitals.map((o) => {
        const p = orbitalAt(o);
        const z = zoneRect(p.x, p.y);
        return (
          <g key={o.id}>
            <rect {...z} rx="6" fill="url(#hatch)" />
            <rect {...z} rx="6" fill="var(--orbital)" fillOpacity="0.1" stroke="var(--orbital)" strokeWidth="2" strokeDasharray="7 5" />
          </g>
        );
      })}

      {/* Placement preview footprint */}
      {preview && <PreviewFootprint preview={preview} N={N} zoneRect={zoneRect} />}

      {/* Ground stones */}
      {ground.map((row, y) =>
        row.map((s, x) => (s ? <StoneMark key={s.id} s={s} x={x} y={y} viewer={viewer} /> : null)),
      )}

      {/* Last move marker */}
      {lastMove && ground[lastMove.y]?.[lastMove.x] && (
        <circle cx={px(lastMove.x)} cy={px(lastMove.y)} r="5"
          fill={ground[lastMove.y][lastMove.x]!.owner === 'BLACK' ? '#f6f5f2' : '#17181b'} />
      )}

      {/* Satellites */}
      {orbitals.map((o) => {
        const p = orbitalAt(o);
        return <Satellite key={o.id} x={px(p.x) + C * 0.5} y={px(p.y) - C * 0.5} owner={o.owner} ttl={o.ttl ?? 0} />;
      })}

      {/* Ghost stone preview */}
      {preview && (preview.tool === 'ground' || preview.tool === 'stealth') && viewer && (
        <g opacity={preview.ok ? 0.55 : 0.9}>
          {preview.ok ? (
            <circle cx={px(preview.point.x)} cy={px(preview.point.y)} r={R}
              fill={viewer === 'BLACK' ? 'url(#gB)' : 'url(#gW)'}
              strokeDasharray={preview.tool === 'stealth' ? '5 4' : undefined}
              stroke={preview.tool === 'stealth' ? 'var(--orbital)' : 'none'} strokeWidth="2.5" />
          ) : (
            <Cross x={px(preview.point.x)} y={px(preview.point.y)} />
          )}
        </g>
      )}
      {preview && !preview.ok && (preview.tool === 'orbital' || preview.tool === 'cyber') && (
        <Cross x={px(preview.point.x)} y={px(preview.point.y)} />
      )}

      {/* Event flashes */}
      {flashes.map((f, i) => (
        <circle key={`${i}-${f.x}-${f.y}-${f.kind}`} className="flash" cx={px(f.x)} cy={px(f.y)} r={R + 4} fill="none"
          stroke={f.kind === 'jam' ? 'var(--cyber)' : f.kind === 'reveal' ? 'var(--orbital)' : 'var(--bad)'} strokeWidth="4" />
      ))}
    </svg>
  );
}

function StoneMark({ s, x, y, viewer }: { s: Stone; x: number; y: number; viewer: Player | null }) {
  const cx = px(x);
  const cy = px(y);
  const hidden = s.visibility === 'CLOAKED';
  const ghost = hidden && viewer !== null; // own cloaked stone during play
  const jam = s.jammedTurnsRemaining;
  return (
    <g>
      {!ghost && <ellipse cx={cx + 2.5} cy={cy + 3.5} rx={R} ry={R * 0.95} fill="#000" opacity="0.28" />}
      <circle cx={cx} cy={cy} r={R} fill={s.owner === 'BLACK' ? 'url(#gB)' : 'url(#gW)'}
        opacity={ghost ? 0.42 : 1}
        stroke={hidden ? 'var(--orbital)' : s.owner === 'WHITE' ? '#9c978c' : 'none'}
        strokeWidth={hidden ? 2.5 : 0.8} strokeDasharray={hidden ? '5 4' : undefined} />
      {hidden && (
        <path d={`M${cx - 7} ${cy} q7 -7 14 0 q-7 7 -14 0z`} fill="none"
          stroke={s.owner === 'BLACK' ? '#cfe9f3' : '#0b5d7a'} strokeWidth="1.6" opacity="0.9" />
      )}
      {jam > 0 && (
        <g>
          <circle className="jam-ring" cx={cx} cy={cy} r={R + 3.5} fill="none" stroke="var(--cyber)" strokeWidth="3" strokeDasharray="6 4" />
          <circle cx={cx + R * 0.78} cy={cy - R * 0.78} r="8" fill="var(--cyber)" />
          <text x={cx + R * 0.78} y={cy - R * 0.78 + 4} textAnchor="middle" fontSize="11" fontWeight="700" fill="#fff" fontFamily="Inter, sans-serif">{jam}</text>
        </g>
      )}
    </g>
  );
}

function Satellite({ x, y, owner, ttl }: { x: number; y: number; owner: Player; ttl: number }) {
  const body = owner === 'BLACK' ? '#17181b' : '#f6f5f2';
  const edge = owner === 'BLACK' ? '#f6f5f2' : '#17181b';
  return (
    <g transform={`translate(${x} ${y})`}>
      <rect x="-17" y="-4" width="10" height="8" rx="1" fill="var(--orbital)" stroke={edge} strokeWidth="1" />
      <rect x="7" y="-4" width="10" height="8" rx="1" fill="var(--orbital)" stroke={edge} strokeWidth="1" />
      <line x1="-7" y1="0" x2="7" y2="0" stroke={edge} strokeWidth="1.5" />
      <rect x="-6" y="-6" width="12" height="12" rx="3" fill={body} stroke={edge} strokeWidth="1.5" />
      <circle cx="0" cy="13" r="8" fill="var(--orbital)" />
      <text x="0" y="17" textAnchor="middle" fontSize="11" fontWeight="700" fill="#fff" fontFamily="Inter, sans-serif">{ttl}</text>
    </g>
  );
}

function Cross({ x, y }: { x: number; y: number }) {
  return (
    <g stroke="var(--bad)" strokeWidth="4" strokeLinecap="round">
      <line x1={x - 9} y1={y - 9} x2={x + 9} y2={y + 9} />
      <line x1={x + 9} y1={y - 9} x2={x - 9} y2={y + 9} />
    </g>
  );
}

function PreviewFootprint({ preview, N, zoneRect }: {
  preview: Preview; N: number;
  zoneRect: (x: number, y: number) => { x: number; y: number; width: number; height: number };
}) {
  const { x, y } = preview.point;
  if (preview.tool === 'orbital') {
    return <rect {...zoneRect(x, y)} rx="6" fill="var(--orbital)" fillOpacity={preview.ok ? 0.22 : 0.08}
      stroke="var(--orbital)" strokeWidth="2.5" />;
  }
  if (preview.tool === 'cyber') {
    const cells = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]
      .map(([dx, dy]) => ({ x: x + dx, y: y + dy }))
      .filter((p) => p.x >= 0 && p.y >= 0 && p.x < N && p.y < N);
    return (
      <g>
        {cells.map((p) => (
          <rect key={`${p.x},${p.y}`} x={px(p.x) - C / 2 + 2} y={px(p.y) - C / 2 + 2} width={C - 4} height={C - 4} rx="7"
            fill="var(--cyber)" fillOpacity={preview.ok ? 0.28 : 0.1} stroke="var(--cyber)" strokeWidth="2" />
        ))}
      </g>
    );
  }
  return null;
}
