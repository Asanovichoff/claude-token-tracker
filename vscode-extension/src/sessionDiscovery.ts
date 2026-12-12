import * as fs from 'fs';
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
    fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(bytes);
    const read = fs.readSync(fd, buf, 0, bytes, 0);
    return buf.subarray(0, read).toString('utf8');
  } catch {
    return '';
  } finally {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch {} }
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
      if (!sessionId && typeof obj['session_id'] === 'string') sessionId = obj['session_id'];
      if (cwd && sessionId) break;
    } catch {}
  }
  return { cwd, sessionId };
}

// Claude Code labels its editor tabs with the session's customTitle (if
// renamed) or aiTitle, truncated to 24 chars + "…" when longer than 25, and
// "Claude Code" while the session has no title yet. Transcripts record those
// titles as {"type":"custom-title","customTitle":…} / {"type":"ai-title","aiTitle":…}.
function tabLabelFor(title: string | null): string {
  if (!title) return 'Claude Code';
  return title.length > 25 ? title.substring(0, 24) + '…' : title;
}

interface TranscriptInfo {
  mtime: number;
  size: number;
  // Title scanning is incremental: bytes before titleOffset have been scanned.
  titleOffset: number;
  customTitle: string | null;
  aiTitle: string | null;
  // From the file head; cached once found, since the head never changes.
  cwd: string | null;
  sessionId: string | null;
}

// In-memory index of one workspace's Claude Code transcripts
// (~/.claude/projects/<encoded workspace>/*.jsonl).
//
// The directory is listed once; after that, fs.watch events update only the
// file that changed, so lookups cost no disk access unless a transcript has
// grown since it was last scanned. rescan() is a safety net for missed events.
export class SessionIndex {
  private readonly projectDir: string;
  private readonly files = new Map<string, TranscriptInfo>();
  private dirWatcher: fs.FSWatcher | null = null;
  private parentWatcher: fs.FSWatcher | null = null;
  private changeTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly workspacePath: string,
    private readonly onChange: () => void,
  ) {
    this.projectDir = join(CLAUDE_PROJECTS_DIR, encodePath(workspacePath));
    this.rescan();
  }

  // Full directory listing. Called at startup and periodically as a fallback.
  rescan(): void {
    let names: string[];
    try {
      names = fs.readdirSync(this.projectDir).filter(f => f.endsWith('.jsonl'));
    } catch {
      // Project directory doesn't exist yet (Claude Code never run here).
      this.files.clear();
      this.watchForProjectDir();
      return;
    }
    const present = new Set(names);
    for (const name of [...this.files.keys()]) if (!present.has(name)) this.files.delete(name);
    for (const name of names) this.statFile(name);
    this.watchProjectDir();
  }

  // Session for a Claude Code tab label, most recently written first on ties.
  findByTabLabel(label: string): ActiveSession | null {
    const want = label.trim();
    for (const [name, info] of this.byRecency()) {
      this.refreshTitles(name, info);
      const title = info.customTitle ?? info.aiTitle;
      if (tabLabelFor(title) !== want && title?.trim() !== want) continue;
      const session = this.toSession(name, info);
      if (session) return session;
    }
    return null;
  }

  // Session whose transcript was written most recently.
  mostRecent(): ActiveSession | null {
    for (const [name, info] of this.byRecency()) {
      const session = this.toSession(name, info);
      if (session) return session;
    }
    return null;
  }

  dispose(): void {
    this.dirWatcher?.close();
    this.parentWatcher?.close();
    if (this.changeTimer) clearTimeout(this.changeTimer);
  }

  // ── internals ──────────────────────────────────────────────────────────────

  private byRecency(): [string, TranscriptInfo][] {
    return [...this.files.entries()].sort((a, b) => b[1].mtime - a[1].mtime);
  }

  private statFile(name: string): void {
    let st: fs.Stats;
    try {
      st = fs.statSync(join(this.projectDir, name));
    } catch {
      this.files.delete(name);
      return;
    }
    const info = this.files.get(name);
    if (!info) {
      this.files.set(name, {
        mtime: st.mtimeMs, size: st.size,
        titleOffset: 0, customTitle: null, aiTitle: null,
        cwd: null, sessionId: null,
      });
      return;
    }
    if (st.size < info.size) {
      // Rewritten or truncated: forget everything derived from its content.
      Object.assign(info, { titleOffset: 0, customTitle: null, aiTitle: null, cwd: null, sessionId: null });
    }
    info.mtime = st.mtimeMs;
    info.size = st.size;
  }

  private watchProjectDir(): void {
    if (this.dirWatcher) return;
    this.parentWatcher?.close();
    this.parentWatcher = null;
    try {
      this.dirWatcher = fs.watch(this.projectDir, { persistent: false }, (_event, filename) => {
        const name = filename?.toString();
        if (name) {
          if (!name.endsWith('.jsonl')) return;
          this.statFile(name);
        } else {
          this.rescan();   // platform didn't say which file; relist
        }
        this.scheduleChange();
      });
      this.dirWatcher.on('error', () => { this.dirWatcher?.close(); this.dirWatcher = null; });
    } catch {
      this.dirWatcher = null;   // rescan() will retry
    }
  }

  // Wait for Claude Code to create this workspace's project directory.
  private watchForProjectDir(): void {
    this.dirWatcher?.close();
    this.dirWatcher = null;
    if (this.parentWatcher) return;
    const encoded = this.projectDir.slice(CLAUDE_PROJECTS_DIR.length + 1);
    try {
      this.parentWatcher = fs.watch(CLAUDE_PROJECTS_DIR, { persistent: false }, (_event, filename) => {
        if (filename && filename.toString() !== encoded) return;
        if (!fs.existsSync(this.projectDir)) return;
        this.rescan();
        this.scheduleChange();
      });
      this.parentWatcher.on('error', () => { this.parentWatcher?.close(); this.parentWatcher = null; });
    } catch {
      this.parentWatcher = null;   // ~/.claude/projects missing too; rescan() will retry
    }
  }

  // Transcripts are written many times per turn; coalesce into one callback.
  private scheduleChange(): void {
    if (this.changeTimer) return;
    this.changeTimer = setTimeout(() => { this.changeTimer = null; this.onChange(); }, 200);
  }

  private toSession(name: string, info: TranscriptInfo): ActiveSession | null {
    const transcriptPath = join(this.projectDir, name);
    if (!info.cwd || !info.sessionId) {
      const head = parseHeadInfo(readHead(transcriptPath));
      info.cwd ??= head.cwd;
      info.sessionId ??= head.sessionId;
    }
    // Skip files whose cwd doesn't match this workspace
    // (handles path-encoding ambiguity for paths sharing a common prefix)
    if (info.cwd && info.cwd !== this.workspacePath) return null;
    if (!info.sessionId) return null;
    return { sessionId: info.sessionId, transcriptPath, projectPath: info.cwd ?? this.workspacePath };
  }

  // Read only the bytes appended since the last scan, up to the last complete line.
  private refreshTitles(name: string, info: TranscriptInfo): void {
    if (info.titleOffset >= info.size) return;
    let fd: number | undefined;
    try {
      fd = fs.openSync(join(this.projectDir, name), 'r');
      const buf = Buffer.alloc(info.size - info.titleOffset);
      const read = fs.readSync(fd, buf, 0, buf.length, info.titleOffset);
      const lastNl = buf.subarray(0, read).lastIndexOf(0x0a);
      if (lastNl < 0) return;
      info.titleOffset += lastNl + 1;
      for (const line of buf.subarray(0, lastNl).toString('utf8').split('\n')) {
        if (!line.includes('"customTitle"') && !line.includes('"aiTitle"')) continue;
        try {
          const obj = JSON.parse(line) as Record<string, unknown>;
          if (obj['type'] === 'custom-title' && typeof obj['customTitle'] === 'string') info.customTitle = obj['customTitle'];
          if (obj['type'] === 'ai-title' && typeof obj['aiTitle'] === 'string') info.aiTitle = obj['aiTitle'];
        } catch {}
      }
    } catch {
    } finally {
      if (fd !== undefined) { try { fs.closeSync(fd); } catch {} }
    }
  }
}
