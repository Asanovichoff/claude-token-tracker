// Registers this extension's Stop hook in ~/.claude/settings.json.
//
// The hook must stay registered while the extension is installed, even when
// no editor window is open (Claude Code also runs in terminals), so it is not
// removed when the extension deactivates. It is removed by the editor's
// `vscode:uninstall` step (src/uninstall.ts) when the extension is uninstalled.
// Used by both the extension host and the uninstall script, so no `vscode` import.

import { readFileSync, writeFileSync, renameSync, mkdirSync, existsSync } from 'fs';
import { dirname, join } from 'path';
import { CLAUDE_SETTINGS_PATH } from './paths';

interface HookEntry {
  type: string;
  command: string;
  async?: boolean;
  timeout?: number;
}

interface HookGroup {
  matcher?: string;
  hooks: HookEntry[];
}

interface ClaudeSettings {
  hooks?: {
    Stop?: HookGroup[];
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export type HookResult = 'unchanged' | 'updated' | 'unreadable';

// Installed extensions live in "<extensions dir>/<publisher>.<name>-<version>/".
// Hooks registered by any version of this extension installed in the same
// extensions directory point into such a folder. Each editor (VS Code, Cursor,
// ...) has its own extensions directory and keeps its own hook: the hooks are
// idempotent, and uninstalling from one editor must not remove another's.
function isOurHook(command: string | undefined, extensionId: string, extensionsDir: string): boolean {
  if (!command) return false;
  const folder = join(extensionsDir, extensionId).toLowerCase() + '-';
  return command.toLowerCase().includes(folder) && /[\\/]dist[\\/]hook\.js"?\s*$/.test(command);
}

function hookCommandFor(extensionPath: string): string {
  return `node --no-warnings "${join(extensionPath, 'dist', 'hook.js')}"`;
}

// Settings file contents, {} if it doesn't exist, or null if it exists but
// can't be parsed — in which case it must not be overwritten.
function readSettings(path: string): ClaudeSettings | null {
  if (!existsSync(path)) return {};
  try {
    const text = readFileSync(path, 'utf8');
    if (!text.trim()) return {};
    const parsed = JSON.parse(text) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as ClaudeSettings : null;
  } catch {
    return null;
  }
}

// Write via a temporary file and rename, so a crash can't leave a truncated file.
function writeSettings(path: string, settings: ClaudeSettings): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(settings, null, 2) + '\n', 'utf8');
  renameSync(tmp, path);
}

// Remove hook entries for which `drop` is true; drop groups left empty.
function filterStopHooks(settings: ClaudeSettings, drop: (h: HookEntry) => boolean): boolean {
  const groups = settings.hooks?.Stop;
  if (!Array.isArray(groups)) return false;
  let changed = false;
  const kept: HookGroup[] = [];
  for (const group of groups) {
    if (!Array.isArray(group?.hooks)) { kept.push(group); continue; }
    const hooks = group.hooks.filter(h => !drop(h));
    if (hooks.length !== group.hooks.length) changed = true;
    if (hooks.length) kept.push({ ...group, hooks });
  }
  if (changed) settings.hooks!.Stop = kept;
  return changed;
}

/**
 * Make sure the Stop hook for the installed copy at `extensionPath` is
 * registered, and remove hooks left behind by other versions of this
 * extension (each version is installed in its own folder).
 */
export function ensureHookRegistered(
  extensionId: string, extensionPath: string, settingsPath = CLAUDE_SETTINGS_PATH,
): HookResult {
  const settings = readSettings(settingsPath);
  if (!settings) return 'unreadable';

  const command = hookCommandFor(extensionPath);
  const extensionsDir = dirname(extensionPath);
  let changed = filterStopHooks(settings, h => isOurHook(h?.command, extensionId, extensionsDir) && h.command !== command);

  settings.hooks ??= {};
  settings.hooks.Stop ??= [];
  const present = settings.hooks.Stop.some(g => g?.hooks?.some(h => h?.command === command));
  if (!present) {
    settings.hooks.Stop.push({ hooks: [{ type: 'command', command, async: true, timeout: 30 }] });
    changed = true;
  }

  if (!changed) return 'unchanged';
  writeSettings(settingsPath, settings);
  return 'updated';
}

/** Remove every Stop hook registered by any version of this extension in `extensionsDir`. */
export function removeAllHooks(
  extensionId: string, extensionsDir: string, settingsPath = CLAUDE_SETTINGS_PATH,
): HookResult {
  const settings = readSettings(settingsPath);
  if (!settings) return 'unreadable';
  if (!filterStopHooks(settings, h => isOurHook(h?.command, extensionId, extensionsDir))) return 'unchanged';
  if (settings.hooks?.Stop?.length === 0) delete settings.hooks.Stop;
  if (settings.hooks && Object.keys(settings.hooks).length === 0) delete settings.hooks;
  writeSettings(settingsPath, settings);
  return 'updated';
}
