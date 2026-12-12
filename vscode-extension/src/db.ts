import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync } from 'fs';
import { dirname } from 'path';
import { DB_PATH } from './paths';
import { estimateCost } from '../../shared/pricing.js';
import { readTranscriptUsage } from '../../shared/usage.js';

// Shared with the CLI (src/db.js) — keep the schema and migrations in sync.
const SCHEMA = `
  CREATE TABLE IF NOT EXISTS sessions (
    session_id          TEXT PRIMARY KEY,
    project_path        TEXT NOT NULL,
    date                TEXT NOT NULL,
    model               TEXT,
    input_tokens        INTEGER DEFAULT 0,
    output_tokens       INTEGER DEFAULT 0,
    cache_create_tokens INTEGER DEFAULT 0,
    cache_read_tokens   INTEGER DEFAULT 0,
    last_line_count     INTEGER DEFAULT 0,
    transcript_path     TEXT,
    first_seen_at       TEXT NOT NULL,
    last_updated_at     TEXT NOT NULL,
    cost_usd            REAL
  );
  CREATE INDEX IF NOT EXISTS idx_date    ON sessions(date);
  CREATE INDEX IF NOT EXISTS idx_project ON sessions(project_path);
  CREATE INDEX IF NOT EXISTS idx_model   ON sessions(model);
`;

// cost_usd is the sum of per-message costs, computed when each response is
// recorded. NULL means "not known yet": rows written before the column
// existed, or by an older hook. backfillCosts() fills those in.

export interface SessionRow {
  session_id: string;
  project_path: string;
  date: string;
  model: string | null;
  input_tokens: number;
  output_tokens: number;
  cache_create_tokens: number;
  cache_read_tokens: number;
  last_line_count: number;
  transcript_path: string | null;
  first_seen_at: string;
  last_updated_at: string;
  cost_usd: number | null;
}

interface Totals {
  input: number;
  output: number;
  cache_create: number;
  cache_read: number;
  cost: number;
  sessions: number;
}

export interface ProjectRow extends Totals { project_path: string; }
export interface DayRow extends Totals { date: string; projects: number; }
export interface AllTimeRow extends Totals { projects: number; }
export interface ModelRow extends Totals { model: string | null; }

const TOTALS = `
  COALESCE(SUM(input_tokens), 0)        AS input,
  COALESCE(SUM(output_tokens), 0)       AS output,
  COALESCE(SUM(cache_create_tokens), 0) AS cache_create,
  COALESCE(SUM(cache_read_tokens), 0)   AS cache_read,
  COALESCE(SUM(cost_usd), 0)            AS cost,
  COUNT(*)                              AS sessions`;

export function openDB(path: string = DB_PATH): DatabaseSync {
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec(SCHEMA);
  // Migrate databases created by older versions
  try { db.exec('ALTER TABLE sessions ADD COLUMN transcript_path TEXT'); } catch {}
  try { db.exec('ALTER TABLE sessions ADD COLUMN cost_usd REAL'); } catch {}
  return db;
}

export function getSession(db: DatabaseSync, sessionId: string): SessionRow | undefined {
  return db.prepare('SELECT * FROM sessions WHERE session_id = ?').get(sessionId) as SessionRow | undefined;
}

export function upsertSession(db: DatabaseSync, opts: {
  sessionId: string;
  projectPath: string;
  date: string;
  model: string | null;
  inputTokens: number;
  outputTokens: number;
  cacheCreateTokens: number;
  cacheReadTokens: number;
  costUsd: number;
  newLineCount: number;
  transcriptPath: string | null;
}): void {
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO sessions
      (session_id, project_path, date, model,
       input_tokens, output_tokens, cache_create_tokens, cache_read_tokens, cost_usd,
       last_line_count, transcript_path, first_seen_at, last_updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(session_id) DO UPDATE SET
      model               = COALESCE(excluded.model, model),
      input_tokens        = input_tokens + excluded.input_tokens,
      output_tokens       = output_tokens + excluded.output_tokens,
      cache_create_tokens = cache_create_tokens + excluded.cache_create_tokens,
      cache_read_tokens   = cache_read_tokens + excluded.cache_read_tokens,
      -- A NULL (unknown) cost stays NULL so backfillCosts() can recompute the
      -- whole session; adding to it would record only the newest turns.
      cost_usd            = CASE WHEN cost_usd IS NULL THEN NULL ELSE cost_usd + excluded.cost_usd END,
      last_line_count     = excluded.last_line_count,
      transcript_path     = COALESCE(excluded.transcript_path, transcript_path),
      last_updated_at     = excluded.last_updated_at
  `).run(
    opts.sessionId, opts.projectPath, opts.date, opts.model ?? null,
    opts.inputTokens, opts.outputTokens, opts.cacheCreateTokens, opts.cacheReadTokens, opts.costUsd,
    opts.newLineCount, opts.transcriptPath ?? null, now, now,
  );
}

// Transcript was compacted/rewritten: zero the counters before re-reading it.
export function resetSessionCounters(db: DatabaseSync, sessionId: string): void {
  db.prepare(`UPDATE sessions SET
    input_tokens=0, output_tokens=0, cache_create_tokens=0, cache_read_tokens=0,
    cost_usd=0, last_line_count=0 WHERE session_id=?`).run(sessionId);
}

/**
 * Fill in cost_usd for sessions recorded without it. Re-reads each session's
 * transcript (up to the lines already counted) for an exact per-message cost;
 * if the transcript is gone, estimates from the stored totals and model.
 * Returns the number of sessions updated.
 */
export async function backfillCosts(db: DatabaseSync): Promise<number> {
  const rows = db.prepare(`
    SELECT session_id, model, input_tokens, output_tokens, cache_create_tokens,
           cache_read_tokens, last_line_count, transcript_path
    FROM sessions WHERE cost_usd IS NULL
  `).all() as unknown as SessionRow[];

  // Only write if the hook hasn't counted more lines in the meantime;
  // a later run picks up anything skipped.
  const update = db.prepare(
    'UPDATE sessions SET cost_usd = ? WHERE session_id = ? AND cost_usd IS NULL AND last_line_count = ?');

  let updated = 0;
  for (const r of rows) {
    let cost: number | null = null;
    if (r.transcript_path && existsSync(r.transcript_path)) {
      try {
        const { totals } = await readTranscriptUsage(r.transcript_path, 0, r.last_line_count);
        cost = totals.cost;
      } catch {}
    }
    cost ??= estimateCost(r.model, r.input_tokens, r.output_tokens, r.cache_create_tokens, r.cache_read_tokens);
    if (update.run(cost, r.session_id, r.last_line_count).changes) updated++;
  }
  return updated;
}

export function hasUnknownCosts(db: DatabaseSync): boolean {
  return !!db.prepare('SELECT 1 FROM sessions WHERE cost_usd IS NULL LIMIT 1').get();
}

export function queryByDate(db: DatabaseSync, date: string): ProjectRow[] {
  return db.prepare(`
    SELECT project_path, ${TOTALS}
    FROM sessions WHERE date = ?
    GROUP BY project_path ORDER BY cost DESC
  `).all(date) as unknown as ProjectRow[];
}

export function queryRange(db: DatabaseSync, fromDate: string, toDate: string): DayRow[] {
  return db.prepare(`
    SELECT date, ${TOTALS}, COUNT(DISTINCT project_path) AS projects
    FROM sessions WHERE date BETWEEN ? AND ?
    GROUP BY date ORDER BY date DESC
  `).all(fromDate, toDate) as unknown as DayRow[];
}

export function queryAllTime(db: DatabaseSync): AllTimeRow {
  return db.prepare(`
    SELECT ${TOTALS}, COUNT(DISTINCT project_path) AS projects
    FROM sessions
  `).get() as unknown as AllTimeRow;
}

export function queryTopProjects(db: DatabaseSync, limit = 10): ProjectRow[] {
  return db.prepare(`
    SELECT project_path, ${TOTALS}
    FROM sessions
    GROUP BY project_path ORDER BY cost DESC LIMIT ?
  `).all(limit) as unknown as ProjectRow[];
}

export function queryAllByModel(db: DatabaseSync): ModelRow[] {
  return db.prepare(`
    SELECT model, ${TOTALS}
    FROM sessions
    GROUP BY model ORDER BY cost DESC
  `).all() as unknown as ModelRow[];
}
