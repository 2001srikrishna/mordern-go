import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App, loadLocal, type Saved } from './App';
import './styles.css';

// Optional host hooks (Claude artifact viewer) for keeping a game across reloads.
interface Hot {
  data?: unknown;
  ready?: (cb: (data: unknown) => void) => void;
  snapshot?: (get: () => unknown) => void;
}
const hot = (window as unknown as { claude?: { hot?: Hot } }).claude?.hot;

let getSnapshot: () => Saved | null = () => null;
hot?.snapshot?.(() => getSnapshot() ?? {});

function boot(data: unknown) {
  const fromHost = data && (data as Saved).v === 2 ? (data as Saved) : null;
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App initial={fromHost ?? loadLocal()} onSnapshot={(g) => (getSnapshot = g)} />
    </StrictMode>,
  );
}

if (hot?.ready) hot.ready(boot);
else boot(hot?.data ?? null);
