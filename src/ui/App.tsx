import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { playBotTurn } from '../ai/runner';
import { RULES, asymmetricControlTarget } from '../engine/constants';
import { applyAction, calculateScore, computeCost, createInitialState, nodeControllers, opponent } from '../engine/engine';
import type { GameMode, GameState, Player, PlayerView, Point, RulesetId } from '../engine/types';
import { GameServer, type ServerSnapshot, type SubmitError, type VisibleLogEntry } from '../server/GameServer';
import { Board, type Preview } from './Board';
import { ERROR_TEXT, TOOLS, coord, describeEvent, factionName, playerName, toolAction, type Tool } from './format';

export interface Settings {
  mode: GameMode;
  ruleset: RulesetId;
  opponent: 'HUMAN' | 'BOT';
  /** Side the human plays against the computer. */
  humanSide: Player;
  privacy: boolean;
}

export interface Saved {
  v: 2;
  settings: Settings;
  server: ServerSnapshot;
  curtain: boolean;
}

const SAVE_KEY = 'modern-go-save-v2';

export function loadLocal(): Saved | null {
  try {
    const raw = localStorage.getItem(SAVE_KEY);
    const s = raw ? (JSON.parse(raw) as Saved) : null;
    return s && s.v === 2 ? s : null;
  } catch {
    return null;
  }
}

function saveLocal(s: Saved | null) {
  try {
    if (s) localStorage.setItem(SAVE_KEY, JSON.stringify(s));
    else localStorage.removeItem(SAVE_KEY);
  } catch {
    /* storage unavailable — play continues unsaved */
  }
}

// ---------------------------------------------------------------------------

export function App({ initial, onSnapshot }: { initial: Saved | null; onSnapshot: (get: () => Saved | null) => void }) {
  const [settings, setSettings] = useState<Settings | null>(initial?.settings ?? null);
  const serverRef = useRef<GameServer | null>(initial ? GameServer.restore(initial.server) : null);
  const [curtain, setCurtain] = useState(initial?.curtain ?? false);
  const [gameId, setGameId] = useState(0);
  const [, setTick] = useState(0);
  const rerender = () => setTick((t) => t + 1);

  const snapshot = useCallback((): Saved | null => {
    const srv = serverRef.current;
    return settings && srv ? { v: 2, settings, server: srv.snapshot(), curtain } : null;
  }, [settings, curtain]);

  useEffect(() => {
    onSnapshot(snapshot);
    saveLocal(snapshot());
  });

  const start = (s: Settings) => {
    serverRef.current = new GameServer(s.mode, { ruleset: s.ruleset });
    setSettings(s);
    setCurtain(false);
    setGameId((g) => g + 1);
  };
  const quit = () => {
    serverRef.current = null;
    setSettings(null);
    saveLocal(null);
  };

  if (!settings || !serverRef.current) return <Setup onStart={start} />;
  return (
    <Game
      key={gameId}
      server={serverRef.current}
      settings={settings}
      curtain={curtain}
      setCurtain={setCurtain}
      onChange={rerender}
      onQuit={quit}
      onRestart={() => start(settings)}
    />
  );
}

// ---------------------------------------------------------------------------
// Game screen
// ---------------------------------------------------------------------------

interface GameProps {
  server: GameServer;
  settings: Settings;
  curtain: boolean;
  setCurtain: (v: boolean) => void;
  onChange: () => void;
  onQuit: () => void;
  onRestart: () => void;
}

function Game({ server, settings, curtain, setCurtain, onChange, onQuit, onRestart }: GameProps) {
  const [tools, setTools] = useState<Record<Player, Tool>>({ BLACK: 'ground', WHITE: 'ground' });
  const [hover, setHover] = useState<Point | null>(null);
  const [toast, setToast] = useState<{ text: string; bad: boolean } | null>(null);
  const [passArmed, setPassArmed] = useState(false);
  const [showFinal, setShowFinal] = useState(true);
  const toastTimer = useRef<number | undefined>(undefined);

  const vsBot = settings.opponent === 'BOT';
  const viewer = vsBot ? settings.humanSide : server.activePlayer;
  const botSide = opponent(settings.humanSide);
  const myTurn = !vsBot || server.activePlayer === viewer;
  const view = server.view(viewer);
  const tool = tools[viewer];
  const setTool = (t: Tool) => setTools((m) => ({ ...m, [viewer]: t }));
  const log = server.logFor(viewer);
  const report = server.gameOver();
  const mode = settings.mode;

  const notify = (text: string, bad = false) => {
    setToast({ text, bad });
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 3200);
  };

  const check = useCallback((p: Point) => previewMove(view, viewer, tool, p), [view, viewer, tool]);

  const submitPlace = (p: Point) => {
    const res = server.submit(viewer, toolAction(tool, p.x, p.y));
    afterSubmit(res.ok, res.error, res.events.some((e) => e.type === 'STEALTH_REVEALED' && e.payload.cause === 'BUMP'));
  };
  const submitPass = () => {
    const res = server.submit(viewer, { type: 'PASS' });
    afterSubmit(res.ok, res.error, false);
  };
  const afterSubmit = (ok: boolean, error: SubmitError | undefined, bumped: boolean) => {
    setPassArmed(false);
    if (!ok) {
      notify(ERROR_TEXT[error!] ?? String(error), true);
      return;
    }
    setHover(null);
    if (bumped) notify('Bump! A hidden enemy stone was there. Your cost is refunded, but the turn is lost.');
    if (settings.privacy && !vsBot && !server.isGameOver) {
      setCurtain(true);
      if (!bumped) setToast(null);
    }
    onChange();
  };

  // Computer opponent: moves through the same server boundary, seeing only its own view.
  const botThinking = vsBot && !report && server.activePlayer === botSide;
  useEffect(() => {
    if (!botThinking) return;
    const t = window.setTimeout(() => {
      playBotTurn(server, botSide, 7919 + server.snapshot().log.length);
      onChange();
    }, 600);
    return () => window.clearTimeout(t);
  }, [botThinking, log.length]);

  const pick = (p: Point, touch: boolean) => {
    if (curtain || report || !myTurn) return;
    // On touch screens: first tap previews, second tap on the same point confirms.
    if (touch && (!hover || hover.x !== p.x || hover.y !== p.y)) {
      setHover(p);
      return;
    }
    submitPlace(p);
  };

  const opponentPassed = log.length > 0 && log[log.length - 1].events.some((e) => e.type === 'PASS');
  const pass = () => {
    if (opponentPassed && !passArmed) {
      setPassArmed(true);
      return;
    }
    submitPass();
  };

  // Hotkeys
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (curtain || report || !myTurn || e.metaKey || e.ctrlKey || e.altKey) return;
      if ((e.target as HTMLElement)?.tagName === 'INPUT') return;
      const t = TOOLS.find((t) => t.key === e.key);
      if (t) setTool(t.id);
      else if (e.key === 'p' || e.key === 'P') pass();
      else if (e.key === 'Escape') setPassArmed(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const preview: Preview | null = hover && !curtain && !report && myTurn ? { point: hover, tool, ok: check(hover).ok } : null;
  const hoverInfo = hover && !report ? check(hover) : null;

  // What changed since this viewer last looked: the most recent log entry.
  const last = log[log.length - 1];
  const flashes = useMemo(() => (last ? eventFlashes(last) : []), [last?.turn, viewer, curtain]);
  const lastMove = useMemo(() => findLastMove(log), [log.length, viewer]);

  // Behind the privacy curtain nothing player-specific is rendered: the board is
  // blank, so the outgoing player can't glimpse the incoming player's hidden stones.
  const blank = useMemo(() => {
    const s = createInitialState('SYMMETRIC', { boardSize: view.boardSize });
    return { ...s, resourceNodes: view.resourceNodes };
  }, [view.boardSize]);
  const boardState: Pick<GameState, 'boardSize' | 'grid' | 'resourceNodes'> =
    report && showFinal ? report.finalState : curtain ? blank : view;
  // Under the curtain, count nodes from public stones only (no one's hidden stones).
  const nodes = curtain && !report
    ? nodeControllers({ ...view, grid: view.grid.map((l) => l.map((r) => r.map((c) => (c?.visibility === 'CLOAKED' ? null : c)))) })
    : nodeControllers(boardState);

  return (
    <div className="min-h-full flex flex-col">
      <header className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 sm:px-6 py-3">
        <h1 className="text-[28px] sm:text-[34px] font-bold tracking-tight m-0">Modern Go</h1>
        <span className="muted text-sm">
          {mode === 'SYMMETRIC' ? 'Symmetric' : 'Superpower vs Insurgent'} · {RULES[settings.ruleset].name} rules · {vsBot ? `vs computer` : 'pass and play'}
        </span>
        <div className="ml-auto flex gap-2">
          <button className="px-3 min-h-11 rounded-lg border border-[var(--line)] bg-[var(--panel)] text-sm" onClick={onRestart}>New game</button>
          <button className="px-3 min-h-11 rounded-lg border border-[var(--line)] bg-[var(--panel)] text-sm" onClick={onQuit}>Menu</button>
        </div>
      </header>

      <main className="flex-1 grid gap-4 px-4 sm:px-6 pb-6 lg:grid-cols-[minmax(0,1fr)_minmax(320px,380px)] items-start">
        <section className="relative mx-auto w-full" style={{ maxWidth: 'min(100%, calc(100dvh - 90px))' }}>
          <Board
            state={boardState}
            viewer={report && showFinal ? null : viewer}
            nodeControl={nodes}
            preview={preview}
            lastMove={lastMove}
            flashes={curtain ? [] : flashes.map((f) => ({ ...f }))}
            interactive={!curtain && !report && myTurn}
            onHover={(p) => setHover(p)}
            onPick={pick}
          />
          {curtain && <Curtain next={viewer} mode={mode} onReveal={() => setCurtain(false)} />}
          {toast && (
            <div role="status" className={`toast absolute left-1/2 -translate-x-1/2 bottom-4 max-w-[92%] px-4 py-2.5 rounded-xl shadow-lg text-[15px] font-medium text-white ${toast.bad ? 'bg-[var(--bad)]' : 'bg-[#17181b]'}`}>
              {toast.text}
            </div>
          )}
        </section>

        <aside className="flex flex-col gap-3">
          {report ? (
            <GameOverPanel report={report} mode={mode} showFinal={showFinal} setShowFinal={setShowFinal} onRestart={onRestart} />
          ) : (
            <>
              <Players view={view} mode={mode} viewer={viewer} nodes={nodes} hidden={curtain} botSide={vsBot ? botSide : null} />
              {!curtain && <Objective view={view} mode={mode} />}
              <Actions
                view={view} viewer={viewer} tool={tool} setTool={setTool}
                hoverInfo={hoverInfo} hover={hover}
                onPass={pass} passArmed={passArmed} opponentPassed={opponentPassed}
                disabled={curtain || !myTurn}
              />
            </>
          )}
          <Log log={log} hidden={curtain} />
          <Rules ruleset={settings.ruleset} />
        </aside>
      </main>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Preview / derived data
// ---------------------------------------------------------------------------

interface PreviewInfo {
  ok: boolean;
  cost: number;
  reason?: string;
  note?: string;
}

/**
 * Validate a move against the viewer's own (sanitized) knowledge. Hidden enemy
 * stones are unknown here, so a move that looks fine may still bump.
 */
function previewMove(view: PlayerView, viewer: Player, tool: Tool, p: Point): PreviewInfo {
  const action = toolAction(tool, p.x, p.y);
  const known = knownState(view);
  const cost = computeCost(known, viewer, action);
  const r = applyAction(known, action);
  let note: string | undefined;
  if (tool === 'ground' && cost > 1) note = 'Enemy orbital surcharge (+1). An adjacent friendly stone provides cover.';
  if (r.valid) {
    const caps = r.events.find((e) => e.type === 'CAPTURED');
    if (caps) note = `Captures ${caps.payload.count}`;
    const jams = r.events.filter((e) => e.type === 'JAMMED').length;
    if (tool === 'cyber') note = jams ? `Jams ${jams} visible stone${jams > 1 ? 's' : ''}` : 'No visible targets';
    if (tool === 'orbital') {
      const rev = r.events.filter((e) => e.type === 'STEALTH_REVEALED').length;
      note = `Sweeps a 3×3 zone${rev ? `, revealing ${rev}` : ''}`;
    }
  }
  return { ok: r.valid, cost, reason: r.error ? ERROR_TEXT[r.error] : undefined, note };
}

/** The viewer's knowledge as a playable state (hidden treasury → 0; it only affects the opponent). */
function knownState(view: PlayerView): GameState {
  return {
    ...view,
    resources: { BLACK: view.resources.BLACK ?? 0, WHITE: view.resources.WHITE ?? 0 },
    positionHashes: [],
  };
}

function eventFlashes(entry: VisibleLogEntry) {
  const out: { x: number; y: number; kind: 'reveal' | 'jam' | 'capture' }[] = [];
  for (const e of entry.events) {
    const p = e.payload as any;
    if (e.type === 'STEALTH_REVEALED') out.push({ x: p.x, y: p.y, kind: 'reveal' });
    if (e.type === 'JAMMED') out.push({ x: p.x, y: p.y, kind: 'jam' });
    if (e.type === 'CAPTURED') for (const s of p.stones) out.push({ x: s.x, y: s.y, kind: 'capture' });
  }
  return out;
}

function findLastMove(log: VisibleLogEntry[]): Point | null {
  for (let i = log.length - 1; i >= Math.max(0, log.length - 2); i--) {
    const placed = log[i].events.find((e) => e.type === 'PLACED' && e.payload.layer === 0);
    if (placed) return { x: placed.payload.x as number, y: placed.payload.y as number };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Panels
// ---------------------------------------------------------------------------

function Players({ view, mode, viewer, nodes, hidden, botSide }: {
  view: PlayerView; mode: GameMode; viewer: Player; nodes: (Player | null)[]; hidden: boolean; botSide: Player | null;
}) {
  return (
    <div className="grid grid-cols-2 gap-3">
      {(['BLACK', 'WHITE'] as Player[]).map((p) => {
        const active = view.activePlayer === p && !hidden;
        return (
          <div key={p} className={`panel p-3 ${active ? 'ring-2 ring-[var(--orbital)]' : ''}`}>
            <div className="flex items-center gap-2">
              <span className={`inline-block w-4 h-4 rounded-full border ${p === 'BLACK' ? 'bg-[#17181b] border-[#17181b]' : 'bg-white border-[#9c978c]'}`} />
              <span className="font-semibold">{playerName(p)}</span>
              {active && (
                <span className="ml-auto text-xs font-semibold text-[var(--orbital)]">
                  {p === botSide ? 'Thinking…' : p === viewer ? 'Your move' : 'To move'}
                </span>
              )}
            </div>
            <div className="text-xs muted mt-0.5">{factionName(mode, p)}{botSide ? (p === botSide ? ' · computer' : ' · you') : ''}</div>
            <div className="display text-[34px] font-bold num mt-2">{view.resources[p] ?? '?'}</div>
            <div className="text-xs muted -mt-0.5">{view.resources[p] === null ? 'resources hidden' : 'resources'}</div>
            <div className="text-sm num mt-2">{view.prisoners[p]} <span className="muted">prisoners</span></div>
            <div className="text-sm num">{nodes.filter((n) => n === p).length} <span className="muted">nodes held</span></div>
          </div>
        );
      })}
    </div>
  );
}

function Objective({ view, mode }: { view: PlayerView; mode: GameMode }) {
  const known = knownState(view);
  const score = calculateScore(known);
  const rules = RULES[view.ruleset];
  if (mode === 'ASYMMETRIC' && rules.asymmetricWin === 'NODES') {
    const round = Math.ceil(view.turn / 2);
    const rounds = Math.ceil((view.maxTurns ?? 0) / 2);
    const held = nodeControllers(known).filter((n) => n === 'BLACK').length;
    const need = rules.asymmetricNodesNeeded;
    return (
      <div className="panel p-3">
        <div className="flex items-baseline justify-between">
          <span className="font-semibold">Superpower objective</span>
          <span className="text-sm muted num">Round {round} / {rounds}</span>
        </div>
        <div className="flex gap-1.5 mt-2" aria-label={`${held} of ${known.resourceNodes.length} nodes held by Black`}>
          {known.resourceNodes.map((_, i) => (
            <div key={i} className={`h-4 flex-1 rounded ${i < held ? 'bg-[var(--ink)]' : 'bg-[var(--panel-2)]'} ${i === need - 1 ? 'ring-2 ring-[var(--cyber)]' : ''}`} />
          ))}
        </div>
        <div className="text-sm mt-1.5 num">
          Black holds <b>{held}</b> of the {need} nodes needed
          <span className="muted"> · from what you can see</span>
        </div>
      </div>
    );
  }
  if (mode === 'ASYMMETRIC') {
    const target = asymmetricControlTarget(view.boardSize);
    const round = Math.ceil(view.turn / 2);
    const rounds = Math.ceil((view.maxTurns ?? 0) / 2);
    const pct = Math.min(100, (score.control.BLACK / (view.boardSize * view.boardSize)) * 100);
    const tgtPct = (target / (view.boardSize * view.boardSize)) * 100;
    return (
      <div className="panel p-3">
        <div className="flex items-baseline justify-between">
          <span className="font-semibold">Superpower objective</span>
          <span className="text-sm muted num">Round {round} / {rounds}</span>
        </div>
        <div className="relative h-4 rounded-full bg-[var(--panel-2)] mt-2 overflow-hidden">
          <div className="absolute inset-y-0 left-0 bg-[var(--ink)]" style={{ width: `${pct}%` }} />
          <div className="absolute inset-y-0 w-0.5 bg-[var(--cyber)]" style={{ left: `${tgtPct}%` }} />
        </div>
        <div className="text-sm mt-1.5 num">
          Black holds <b>{score.control.BLACK}</b> of {target} needed
          <span className="muted"> · estimate from what you can see</span>
        </div>
      </div>
    );
  }
  return (
    <div className="panel p-3">
      <div className="flex items-baseline justify-between">
        <span className="font-semibold">Score estimate</span>
        <span className="text-sm muted num">Move {view.turn}</span>
      </div>
      <div className="grid grid-cols-2 gap-2 mt-1 num">
        {(['BLACK', 'WHITE'] as Player[]).map((p) => (
          <div key={p}>
            <div><span className="display text-[28px] font-bold">{score[p].total}</span> <span className="text-sm muted">{playerName(p)}</span></div>
            <div className="text-xs muted">{score[p].territory} area · {score[p].stones} stones{rules.scoreIncludesPrisoners ? ` · ${score[p].prisoners} captured` : ''}{score[p].komi ? ` · ${score[p].komi} komi` : ''}</div>
          </div>
        ))}
      </div>
      <div className="text-xs muted mt-1">Area scoring from what you can see; hidden stones may change it.</div>
    </div>
  );
}

function Actions(props: {
  view: PlayerView; viewer: Player; tool: Tool; setTool: (t: Tool) => void;
  hoverInfo: PreviewInfo | null; hover: Point | null;
  onPass: () => void; passArmed: boolean; opponentPassed: boolean; disabled: boolean;
}) {
  const { view, viewer, tool, setTool, hoverInfo, hover, onPass, passArmed, opponentPassed, disabled } = props;
  const insurgent = view.mode === 'ASYMMETRIC' && viewer === 'WHITE';
  const baseCost: Record<Tool, string> = {
    ground: insurgent ? '1' : '1–2',
    stealth: insurgent ? '1' : '2',
    orbital: '3',
    cyber: '3',
  };
  const current = TOOLS.find((t) => t.id === tool)!;
  const cooldown = view.cyberCooldown[viewer];
  return (
    <div className="panel p-3">
      <div className="grid grid-cols-2 gap-2">
        {TOOLS.map((t) => {
          const on = t.id === tool;
          const accent = t.id === 'orbital' || t.id === 'stealth' ? 'var(--orbital)' : t.id === 'cyber' ? 'var(--cyber)' : 'var(--ink)';
          return (
            <button key={t.id} disabled={disabled || (t.id === 'cyber' && cooldown > 0)} onClick={() => setTool(t.id)} aria-pressed={on}
              className={`text-left rounded-xl px-3 py-2 min-h-11 border-2 ${on ? 'bg-[var(--panel-2)]' : 'border-transparent bg-[var(--panel-2)]/50 hover:bg-[var(--panel-2)]'}`}
              style={on ? { borderColor: accent } : undefined}>
              <div className="flex items-center gap-2">
                <kbd className="text-[11px] font-semibold rounded px-1.5 py-0.5 border border-[var(--line)] muted">{t.key}</kbd>
                <span className="font-semibold">{t.name}</span>
                <span className="ml-auto text-sm num muted">{t.id === 'cyber' && cooldown > 0 ? `in ${cooldown}` : baseCost[t.id]}</span>
              </div>
            </button>
          );
        })}
      </div>
      <p className="text-sm muted mt-2 mb-0 min-h-[2.6em]">{current.blurb}</p>
      <div className="mt-2 text-sm min-h-[2.8em] rounded-lg bg-[var(--panel-2)] px-3 py-2">
        {hover && hoverInfo ? (
          hoverInfo.ok ? (
            <span><b>{coord(hover.x, hover.y)}</b> · cost <b className="num">{hoverInfo.cost}</b>{hoverInfo.note ? ` · ${hoverInfo.note}` : ''}</span>
          ) : (
            <span className="text-[var(--bad)]"><b>{coord(hover.x, hover.y)}</b> · {hoverInfo.reason}</span>
          )
        ) : (
          <span className="muted">Point at the board to preview cost. On touch screens, tap once to preview and again to place.</span>
        )}
      </div>
      <button onClick={onPass} disabled={disabled}
        className={`mt-2 w-full min-h-11 rounded-xl font-semibold border-2 ${passArmed ? 'border-[var(--cyber)] text-[var(--cyber)]' : 'border-[var(--line)]'}`}>
        {passArmed ? 'Confirm pass — this ends the game' : <>Pass <kbd className="text-[11px] muted ml-1">P</kbd>{opponentPassed ? <span className="text-sm muted font-normal"> · opponent just passed</span> : null}</>}
      </button>
    </div>
  );
}

function Log({ log, hidden }: { log: VisibleLogEntry[]; hidden: boolean }) {
  const lines: { key: string; turn: number; text: string; covert?: boolean }[] = [];
  for (const e of log) {
    if (e.covert) lines.push({ key: `${e.turn}-c`, turn: e.turn, text: `${playerName(e.player)} made a covert move`, covert: true });
    e.events.forEach((ev, i) => {
      const t = describeEvent(ev);
      if (t) lines.push({ key: `${e.turn}-${i}`, turn: e.turn, text: t });
    });
  }
  const recent = lines.slice(-40).reverse();
  return (
    <div className="panel p-3">
      <div className="font-semibold mb-1">Event log</div>
      {hidden ? (
        <div className="text-sm muted">Hidden until the next player takes the device.</div>
      ) : recent.length === 0 ? (
        <div className="text-sm muted">No moves yet. Black moves first.</div>
      ) : (
        <ol className="list-none m-0 p-0 max-h-56 overflow-y-auto text-sm">
          {recent.map((l) => (
            <li key={l.key} className="flex gap-2 py-0.5">
              <span className="muted num w-8 shrink-0 text-right">{l.turn}</span>
              <span className={l.covert ? 'italic muted' : ''}>{l.text}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function Curtain({ next, mode, onReveal }: { next: Player; mode: GameMode; onReveal: () => void }) {
  return (
    <div className="absolute inset-0 rounded-[14px] bg-[var(--bg)] flex flex-col items-center justify-center text-center p-6 gap-4">
      <div className={`w-16 h-16 rounded-full shadow-lg ${next === 'BLACK' ? 'bg-[radial-gradient(circle_at_35%_30%,#5b5d63,#050506)]' : 'bg-[radial-gradient(circle_at_35%_30%,#fff,#bdb9b0)]'}`} />
      <h2 className="text-[32px] sm:text-[40px] font-bold m-0">Pass the device to {playerName(next)}</h2>
      <p className="muted m-0 max-w-md">{factionName(mode, next)} commander only. Your hidden stones will appear once you take over.</p>
      <button autoFocus onClick={onReveal} className="min-h-11 px-6 rounded-xl font-semibold text-white bg-[var(--orbital)]">
        I'm {playerName(next)} — show my board
      </button>
    </div>
  );
}

function GameOverPanel({ report, mode, showFinal, setShowFinal, onRestart }: {
  report: NonNullable<ReturnType<GameServer['gameOver']>>; mode: GameMode;
  showFinal: boolean; setShowFinal: (v: boolean) => void; onRestart: () => void;
}) {
  const { winner, score } = report;
  const target = asymmetricControlTarget(report.finalState.boardSize);
  const rules = RULES[report.finalState.ruleset];
  const nodesHeld = nodeControllers(report.finalState).filter((n) => n === 'BLACK').length;
  const rows: [string, (p: Player) => number][] = [
    ['Territory', (p) => score[p].territory],
    ['Stones', (p) => score[p].stones],
    ...(rules.scoreIncludesPrisoners ? [['Prisoners', (p: Player) => score[p].prisoners] as [string, (p: Player) => number]] : []),
    ...(rules.komi && mode === 'SYMMETRIC' ? [['Komi', (p: Player) => score[p].komi] as [string, (p: Player) => number]] : []),
    ['Total', (p) => score[p].total],
  ];
  return (
    <div className="panel p-4">
      <h2 className="text-[34px] font-bold m-0">{winner === 'DRAW' ? 'Draw' : `${playerName(winner)} wins`}</h2>
      <p className="muted mt-1 mb-3">
        {mode === 'ASYMMETRIC'
          ? rules.asymmetricWin === 'AREA_60'
            ? `Black controlled ${score.control.BLACK} of the ${target} intersections needed.`
            : `Black held ${nodesHeld} of the ${rules.asymmetricNodesNeeded} nodes needed.`
          : rules.scoreIncludesPrisoners
            ? 'Final area score plus prisoners, all hidden stones revealed.'
            : 'Final area score (prisoners not counted), all hidden stones revealed.'}
      </p>
      {mode === 'SYMMETRIC' && (
        <table className="w-full text-sm num">
          <thead><tr className="text-left muted"><th className="font-medium py-1"></th><th className="font-medium">Black</th><th className="font-medium">White</th></tr></thead>
          <tbody>
            {rows.map(([label, f]) => (
              <tr key={label} className={label === 'Total' ? 'font-bold border-t border-[var(--line)]' : ''}>
                <td className="py-1">{label}</td><td>{f('BLACK')}</td><td>{f('WHITE')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <label className="flex items-center gap-2 mt-3 text-sm min-h-11">
        <input type="checkbox" id="show-final" className="w-5 h-5" checked={showFinal} onChange={(e) => setShowFinal(e.target.checked)} />
        Reveal every hidden stone on the board
      </label>
      <button onClick={onRestart} className="mt-2 w-full min-h-11 rounded-xl font-semibold text-white bg-[var(--orbital)]">Play again</button>
    </div>
  );
}

function Rules({ ruleset }: { ruleset: RulesetId }) {
  const revised = ruleset === 'REVISED';
  return (
    <details className="panel p-3 text-sm">
      <summary className="font-semibold cursor-pointer min-h-8">How to play</summary>
      <ul className="pl-5 mt-2 space-y-1.5">
        <li><b>Ground</b> stones capture like Go: a group with no empty neighbours is removed. Area scoring: stones + surrounded empty points + prisoners.</li>
        <li><b>Stealth</b> stones are invisible to your opponent. If they try to play on one, it is revealed, they keep their resources, and they lose the turn.</li>
        <li><b>Orbital</b> units sweep a 3×3 zone: hidden enemy stones there are revealed, no new stealth stones can be placed there, and enemy ground stones there cost +1 unless placed next to one of their own. They burn out after 8 of their owner's turns.</li>
        {revised ? (
          <li><b>Cyber pulses</b> jam enemy stones on a point and its 4 neighbours for 2 turns: they stand alone and don't connect. A boxed-in jammed stone dies on its attacker's <i>next</i> move, so its owner gets one turn to free it. A pulse also shoots down enemy satellites it covers. Recharges for 3 of your turns.</li>
        ) : (
          <li><b>Cyber pulses</b> jam enemy stones on a point and its 4 neighbours. Jammed stones stand alone for 2 turns: they don't connect, and if boxed in they are captured at once.</li>
        )}
        <li><b>Resource nodes</b> (the diamonds) count when you sit on one or hold 3 of its 4 sides. {revised ? 'Every two nodes you hold pay +1 per turn.' : 'Each pays +1 per turn.'}</li>
        <li><b>Asymmetric:</b> {revised
          ? 'the Superpower (Black) must hold 3 of the 5 nodes at round 60.'
          : 'the Superpower (Black) must control 60% of the board by round 60.'} The Insurgent (White) wins by denying that, and cloaks cheaply.</li>
        {revised && <li><b>Revised rules</b> also hide each side's treasury from the other, score by area alone, and use a simple ko rule.</li>}
        <li>Two passes in a row end the game. Hotkeys: <kbd>1</kbd>–<kbd>4</kbd> choose, <kbd>P</kbd> passes.</li>
      </ul>
    </details>
  );
}

// ---------------------------------------------------------------------------
// Setup screen
// ---------------------------------------------------------------------------

function demoState(): GameState {
  let s = createInitialState('SYMMETRIC');
  const seq: [number, number, number, boolean?][] = [
    [0, 3, 3], [0, 9, 9], [0, 9, 3], [0, 3, 9], [0, 4, 5], [0, 8, 7, true], [1, 6, 6], [0, 7, 5],
    [0, 6, 4], [0, 8, 4], [0, 4, 8, true], [0, 10, 5], [0, 2, 6], [2, 6, 5],
  ];
  for (const [layer, x, y, cloaked] of seq) {
    const r = applyAction(s, { type: 'PLACE_STONE', layer: layer as 0 | 1 | 2, x, y, cloaked });
    if (r.valid) s = r.nextState;
  }
  return s;
}

function Segmented<T extends string>({ label, value, options, onChange }: {
  label: string; value: T; options: { id: T; name: string }[]; onChange: (v: T) => void;
}) {
  return (
    <div>
      <div className="text-sm font-semibold mb-1.5">{label}</div>
      <div className="flex rounded-xl bg-[var(--panel-2)] p-1 gap-1" role="radiogroup" aria-label={label}>
        {options.map((o) => (
          <button key={o.id} role="radio" aria-checked={value === o.id} onClick={() => onChange(o.id)}
            className={`flex-1 min-h-11 rounded-lg px-3 text-[15px] font-medium ${value === o.id ? 'bg-[var(--panel)] shadow-sm ring-1 ring-[var(--line)]' : 'muted'}`}>
            {o.name}
          </button>
        ))}
      </div>
    </div>
  );
}

function Setup({ onStart }: { onStart: (s: Settings) => void }) {
  const [mode, setMode] = useState<GameMode>('SYMMETRIC');
  const [ruleset, setRuleset] = useState<RulesetId>('REVISED');
  const [opp, setOpp] = useState<'HUMAN' | 'BOT'>('BOT');
  const [humanSide, setHumanSide] = useState<Player>('BLACK');
  const [privacy, setPrivacy] = useState(true);
  const demo = useMemo(demoState, []);
  const r = RULES[ruleset];
  const sr = r.startingResources;
  const modes: { id: GameMode; title: string; text: string }[] = [
    { id: 'SYMMETRIC', title: 'Symmetric', text: `Near-peer rivals. ${sr.SYMMETRIC.BLACK} resources each, empty board, highest area score wins${r.komi ? ` (White gets ${r.komi} komi)` : ''}.` },
    {
      id: 'ASYMMETRIC',
      title: 'Superpower vs Insurgent',
      text: `Black starts with ${sr.ASYMMETRIC.BLACK} resources, 4 stones and a satellite, and must ${
        r.asymmetricWin === 'AREA_60' ? 'hold 60% of the board' : `hold ${r.asymmetricNodesNeeded} of the 5 nodes`
      } by round 60. White starts with ${sr.ASYMMETRIC.WHITE}, cloaks for 1 and ignores orbital taxes.`,
    },
  ];
  const sideName = (p: Player) => `${playerName(p)}${mode === 'ASYMMETRIC' ? ` (${factionName(mode, p)})` : ''}`;
  return (
    <div className="min-h-full grid lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)] gap-6 lg:gap-10 px-4 sm:px-8 py-6 lg:py-10 items-center max-w-[1240px] mx-auto">
      <div className="order-2 lg:order-1 w-full mx-auto" style={{ maxWidth: 'min(100%, calc(100dvh - 60px))' }}>
        <Board state={demo} viewer={null} nodeControl={nodeControllers(demo)} preview={null} lastMove={null}
          flashes={[]} interactive={false} onHover={() => {}} onPick={() => {}} />
      </div>
      <div className="order-1 lg:order-2 flex flex-col gap-4">
        <div>
          <h1 className="text-[44px] sm:text-[52px] font-bold m-0">Modern Go</h1>
          <p className="text-[17px] muted mt-3 mb-0 max-w-[60ch]">
            Go, fought on three layers. Hide stones in the fog, sweep the board from orbit, and jam enemy groups apart — all on a budget.
          </p>
        </div>
        <div className="grid gap-3" role="radiogroup" aria-label="Game mode">
          {modes.map((m) => (
            <button key={m.id} role="radio" aria-checked={mode === m.id} onClick={() => setMode(m.id)}
              className={`panel text-left p-4 border-2 ${mode === m.id ? '!border-[var(--orbital)]' : ''}`}>
              <div className="font-semibold text-[17px]">{m.title}</div>
              <div className="text-sm muted mt-1">{m.text}</div>
            </button>
          ))}
        </div>
        <div className="grid sm:grid-cols-2 gap-3">
          <Segmented label="Rules" value={ruleset} onChange={setRuleset}
            options={[{ id: 'REVISED', name: 'Revised' }, { id: 'CLASSIC', name: 'Classic' }]} />
          <Segmented label="Opponent" value={opp} onChange={setOpp}
            options={[{ id: 'BOT', name: 'Computer' }, { id: 'HUMAN', name: 'Friend' }]} />
        </div>
        <p className="text-sm muted m-0 -mt-1">{r.summary}</p>
        {opp === 'BOT' ? (
          <Segmented label="You play" value={humanSide} onChange={setHumanSide}
            options={[{ id: 'BLACK', name: sideName('BLACK') }, { id: 'WHITE', name: sideName('WHITE') }]} />
        ) : (
          <label className="flex items-start gap-3 text-[15px] min-h-11">
            <input type="checkbox" id="privacy" className="w-5 h-5 mt-0.5" checked={privacy} onChange={(e) => setPrivacy(e.target.checked)} />
            <span><b>Pass-and-play privacy screen</b><br /><span className="muted text-sm">Covers the board between turns so neither player sees the other's hidden stones.</span></span>
          </label>
        )}
        <button onClick={() => onStart({ mode, ruleset, opponent: opp, humanSide, privacy })}
          className="min-h-12 rounded-xl font-semibold text-white text-[17px] bg-[var(--orbital)] hover:brightness-110">
          {opp === 'BOT' ? 'Play the computer' : 'Start pass-and-play game'}
        </button>
        <p className="text-sm muted m-0">The board on the left is a sample position: dashed stones are hidden, the cyan box is an orbital zone, the red ring is a jammed stone.</p>
      </div>
    </div>
  );
}
