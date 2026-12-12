import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DB_PATH } from './paths.js';
import { estimateCost } from '../shared/pricing.js';
import { readTranscriptUsage } from '../shared/usage.js';

// Shared with the VSCode extension (vscode-extension/src/db.ts) — keep the
// schema and migrations in sync. cost_usd is the sum of per-message costs;
// NULL means not known yet (rows from older versions), see backfillCosts().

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

export function openDB(path = DB_PATH) {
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

// Fill in cost_usd for sessions recorded without it: exact per-message costs
// from the transcript (up to the lines already counted), or an estimate from
// the stored totals if the transcript is gone. Returns sessions updated.
export async function backfillCosts(db) {
  const rows = db.prepare(`
    SELECT session_id, model, input_tokens, output_tokens, cache_create_tokens,
           cache_read_tokens, last_line_count, transcript_path
    FROM sessions WHERE cost_usd IS NULL
  `).all();
  const update = db.prepare(
    'UPDATE sessions SET cost_usd = ? WHERE session_id = ? AND cost_usd IS NULL AND last_line_count = ?');
  let updated = 0;
  for (const r of rows) {
    let cost = null;
    if (r.transcript_path && existsSync(r.transcript_path)) {
      try { cost = (await readTranscriptUsage(r.transcript_path, 0, r.last_line_count)).totals.cost; } catch {}
    }
    cost ??= estimateCost(r.model, r.input_tokens, r.output_tokens, r.cache_create_tokens, r.cache_read_tokens);
    if (update.run(cost, r.session_id, r.last_line_count).changes) updated++;
  }
  return updated;
}

// Open the DB with all costs known, for reporting.
export async function openDBForStats() {
  const db = openDB();
  await backfillCosts(db);
  return db;
}

export function resetSessionCounters(db, sessionId) {
  db.prepare(`UPDATE sessions SET
    input_tokens=0, output_tokens=0, cache_create_tokens=0, cache_read_tokens=0,
    cost_usd=0, last_line_count=0 WHERE session_id=?`).run(sessionId);
}

export function upsertSession(db, {
  sessionId, projectPath, date, model,
  inputTokens, outputTokens, cacheCreateTokens, cacheReadTokens, costUsd,
  newLineCount, transcriptPath,
}) {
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
      -- NULL (unknown) stays NULL so backfillCosts() recomputes the whole session
      cost_usd            = CASE WHEN cost_usd IS NULL THEN NULL ELSE cost_usd + excluded.cost_usd END,
      last_line_count     = excluded.last_line_count,
      transcript_path     = COALESCE(excluded.transcript_path, transcript_path),
      last_updated_at     = excluded.last_updated_at
  `).run(
    sessionId, projectPath, date, model ?? null,
    inputTokens, outputTokens, cacheCreateTokens, cacheReadTokens, costUsd,
    newLineCount, transcriptPath ?? null, now, now,
  );
}

export function getSession(db, sessionId) {
  return db.prepare('SELECT * FROM sessions WHERE session_id = ?').get(sessionId);
}

export function queryByDate(db, date) {
  return db.prepare(`
    SELECT project_path,
           SUM(input_tokens) AS input, SUM(output_tokens) AS output,
           SUM(cache_create_tokens) AS cache_create, SUM(cache_read_tokens) AS cache_read,
           SUM(cost_usd) AS cost, COUNT(*) AS sessions
    FROM sessions WHERE date = ?
    GROUP BY project_path ORDER BY cost DESC
  `).all(date);
}

export function queryRange(db, fromDate, toDate) {
  return db.prepare(`
    SELECT date,
           SUM(input_tokens) AS input, SUM(output_tokens) AS output,
           SUM(cache_create_tokens) AS cache_create, SUM(cache_read_tokens) AS cache_read,
           SUM(cost_usd) AS cost, COUNT(*) AS sessions, COUNT(DISTINCT project_path) AS projects
    FROM sessions WHERE date BETWEEN ? AND ?
    GROUP BY date ORDER BY date DESC
  `).all(fromDate, toDate);
}

export function queryAllTime(db) {
  return db.prepare(`
    SELECT
      SUM(input_tokens) AS input, SUM(output_tokens) AS output,
      SUM(cache_create_tokens) AS cache_create, SUM(cache_read_tokens) AS cache_read,
      SUM(cost_usd) AS cost, COUNT(*) AS sessions, COUNT(DISTINCT project_path) AS projects
    FROM sessions
  `).get();
}

export function queryByProject(db, projectPath) {
  return db.prepare(`
    SELECT session_id, date,
           input_tokens AS input, output_tokens AS output,
           cache_create_tokens AS cache_create, cache_read_tokens AS cache_read,
           cost_usd AS cost, model, transcript_path, last_updated_at
    FROM sessions WHERE project_path = ?
    ORDER BY last_updated_at DESC LIMIT 50
  `).all(projectPath);
}

export function queryTopProjects(db, limit = 10) {
  return db.prepare(`
    SELECT project_path,
           SUM(input_tokens) AS input, SUM(output_tokens) AS output,
           SUM(cache_create_tokens) AS cache_create, SUM(cache_read_tokens) AS cache_read,
           SUM(cost_usd) AS cost, COUNT(*) AS sessions
    FROM sessions
    GROUP BY project_path ORDER BY cost DESC LIMIT ?
  `).all(limit);
}

export function queryAllByModel(db) {
  return db.prepare(`
    SELECT model,
           SUM(input_tokens) AS input, SUM(output_tokens) AS output,
           SUM(cache_create_tokens) AS cache_create, SUM(cache_read_tokens) AS cache_read,
           SUM(cost_usd) AS cost, COUNT(*) AS sessions
    FROM sessions
    GROUP BY model ORDER BY cost DESC
  `).all();
}

export function querySession(db, sessionId) {
  return db.prepare('SELECT * FROM sessions WHERE session_id = ?').get(sessionId);
}
