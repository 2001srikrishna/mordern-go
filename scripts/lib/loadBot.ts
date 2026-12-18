// Load the bot as it was at a git ref, for comparisons and fixed benchmarks.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { rankActions } from '../../src/ai/bot';

export const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

export async function loadBotAt(ref: string): Promise<typeof rankActions> {
  const source = execFileSync('git', ['show', `${ref}:src/ai/bot.ts`], { cwd: root, encoding: 'utf8' });
  const dir = join(root, 'node_modules', '.cache', 'bots');
  mkdirSync(dir, { recursive: true });
  const safe = ref.replace(/[^A-Za-z0-9_.-]/g, '_');
  const file = join(dir, `bot-${safe}.ts`);
  writeFileSync(file, source.replaceAll("'../engine/", `'${join(root, 'src', 'engine')}/`));
  return ((await import(pathToFileURL(file).href)) as { rankActions: typeof rankActions }).rankActions;
}
