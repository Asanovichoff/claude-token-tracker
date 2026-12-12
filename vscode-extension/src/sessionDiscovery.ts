import { existsSync, readdirSync, statSync, openSync, readSync, closeSync } from 'fs';
import { join } from 'path';
import { CLAUDE_PROJECTS_DIR } from './paths';

export interface ActiveSession {
  sessionId: string;
  transcriptPath: string;
  projectPath: string;
}

// Encode a filesystem path the same way Claude Code does:
// replace every non-alphanumeric character (/, ., _, spaces…) with "-"
function encodePath(p: string): string {
  return p.replace(/[^a-zA-Z0-9]/g, '-');
}

// Read the first N bytes of a file synchronously
function readHead(filePath: string, bytes = 8192): string {
  let fd: number | undefined;
  try {
    fd = openSync(filePath, 'r');
    const buf = Buffer.alloc(bytes);
    const read = readSync(fd, buf, 0, bytes, 0);
    return buf.subarray(0, read).toString('utf8');
  } catch {
    return '';
  } finally {
    if (fd !== undefined) { try { closeSync(fd); } catch {} }
  }
}

// Parse the first cwd field and first session_id from JSONL head bytes
function parseHeadInfo(head: string): { cwd: string | null; sessionId: string | null } {
  let cwd: string | null = null;
  let sessionId: string | null = null;

  for (const line of head.split('\n')) {
    if (!line.trim()) continue;
    try {
      const obj = JSON.parse(line) as Record<string, unknown>;
      if (!cwd && typeof obj['cwd'] === 'string') cwd = obj['cwd'];
      if (!sessionId && typeof obj['sessionId'] === 'string') sessionId = obj['sessionId'];
      // Also look for session_id in various shapes
      if (!sessionId && typeof obj['session_id'] === 'string') sessionId = obj['session_id'];
      if (cwd && sessionId) break;
    } catch {}
  }
  return { cwd, sessionId };
}

export function discoverActiveSession(workspacePath: string): ActiveSession | null {
  const encoded = encodePath(workspacePath);
  const projectDir = join(CLAUDE_PROJECTS_DIR, encoded);

  if (!existsSync(projectDir)) return null;

  let files: { name: string; mtime: number }[];
  try {
    files = readdirSync(projectDir)
      .filter(f => f.endsWith('.jsonl'))
      .map(f => {
        const full = join(projectDir, f);
        const mtime = statSync(full).mtimeMs;
        return { name: f, mtime };
      })
      .sort((a, b) => b.mtime - a.mtime);
  } catch {
    return null;
  }

  for (const file of files) {
    const transcriptPath = join(projectDir, file.name);
    const head = readHead(transcriptPath);
    const { cwd, sessionId } = parseHeadInfo(head);

    // Skip files whose cwd doesn't match this workspace
    // (handles path-encoding ambiguity for paths sharing a common prefix)
    if (cwd && cwd !== workspacePath) continue;

    if (sessionId) {
      return {
        sessionId,
        transcriptPath,
        projectPath: cwd ?? workspacePath,
      };
    }
  }

  return null;
}

// ── Match a Claude Code editor tab to its transcript ─────────────────────────
// Claude Code labels its tabs with the session's customTitle (if renamed) or
// aiTitle, truncated to 24 chars + "…" when longer than 25; "Claude Code" when
// the session has no title yet. Transcripts record those titles as
// {"type":"custom-title","customTitle":…} / {"type":"ai-title","aiTitle":…}.

interface TitleCache { offset: number; customTitle: string | null; aiTitle: string | null; }
const titleCache = new Map<string, TitleCache>();

function scanTitles(filePath: string): TitleCache {
  let c = titleCache.get(filePath);
  if (!c) { c = { offset: 0, customTitle: null, aiTitle: null }; titleCache.set(filePath, c); }
  let fd: number | undefined;
  try {
    fd = openSync(filePath, 'r');
    const size = statSync(filePath).size;
    if (size < c.offset) { c.offset = 0; c.customTitle = null; c.aiTitle = null; }
    if (size === c.offset) return c;
    const buf = Buffer.alloc(size - c.offset);
    const read = readSync(fd, buf, 0, buf.length, c.offset);
    const text = buf.subarray(0, read).toString('utf8');
    const lastNl = text.lastIndexOf('\n');
    if (lastNl < 0) return c;
    c.offset += Buffer.byteLength(text.slice(0, lastNl + 1), 'utf8');
    for (const line of text.slice(0, lastNl).split('\n')) {
      if (!line.includes('"customTitle"') && !line.includes('"aiTitle"')) continue;
      try {
        const obj = JSON.parse(line) as Record<string, unknown>;
        if (obj['type'] === 'custom-title' && typeof obj['customTitle'] === 'string') c.customTitle = obj['customTitle'];
        if (obj['type'] === 'ai-title' && typeof obj['aiTitle'] === 'string') c.aiTitle = obj['aiTitle'];
      } catch {}
    }
  } catch {
  } finally {
    if (fd !== undefined) { try { closeSync(fd); } catch {} }
  }
  return c;
}

function tabLabelFor(title: string | null): string {
  if (!title) return 'Claude Code';
  return title.length > 25 ? title.substring(0, 24) + '…' : title;
}

export function findSessionByTabLabel(workspacePath: string, label: string): ActiveSession | null {
  const projectDir = join(CLAUDE_PROJECTS_DIR, encodePath(workspacePath));
  if (!existsSync(projectDir)) return null;

  let files: { name: string; mtime: number }[];
  try {
    files = readdirSync(projectDir)
      .filter(f => f.endsWith('.jsonl'))
      .map(f => ({ name: f, mtime: statSync(join(projectDir, f)).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime);   // most recent first wins on duplicate titles
  } catch {
    return null;
  }

  const want = label.trim();
  for (const file of files) {
    const transcriptPath = join(projectDir, file.name);
    const t = scanTitles(transcriptPath);
    const title = t.customTitle ?? t.aiTitle;
    if (tabLabelFor(title) !== want && title?.trim() !== want) continue;
    const { cwd, sessionId } = parseHeadInfo(readHead(transcriptPath));
    if (cwd && cwd !== workspacePath) continue;
    return {
      sessionId: sessionId ?? file.name.replace(/\.jsonl$/, ''),
      transcriptPath,
      projectPath: cwd ?? workspacePath,
    };
  }
  return null;
}
