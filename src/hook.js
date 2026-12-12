#!/usr/bin/env node --no-warnings
// Called by Claude Code's Stop hook via stdin JSON, at the end of every turn.
// Reads new entries from the session transcript, extracts token usage and
// per-message cost, and persists cumulative totals to the SQLite database.

import { openDB, upsertSession, getSession, resetSessionCounters } from './db.js';
import { readTranscriptUsage, UsageTotals } from '../shared/usage.js';

async function readStdin() {
  return new Promise((resolve) => {
    const chunks = [];
    process.stdin.on('data', (d) => chunks.push(d));
    process.stdin.on('end', () => resolve(Buffer.concat(chunks).toString()));
    // If stdin closes immediately (e.g. testing without pipe), resolve empty
    setTimeout(() => resolve('{}'), 3000);
  });
}

async function main() {
  const raw = await readStdin();

  let input;
  try {
    input = JSON.parse(raw);
  } catch {
    process.exit(0);
  }

  const { session_id: sessionId, transcript_path: transcriptPath, cwd } = input;
  if (!sessionId || !transcriptPath) process.exit(0);

  const db = openDB();
  const existing = getSession(db, sessionId);
  const startLine = existing?.last_line_count ?? 0;

  const empty = (lines) => ({ totals: new UsageTotals(), totalLines: lines });
  let { totals, totalLines } = await readTranscriptUsage(transcriptPath, startLine).catch(() => empty(startLine));

  // Guard: if file was compacted and line count shrank, reprocess from start
  if (totalLines < startLine) {
    ({ totals, totalLines } = await readTranscriptUsage(transcriptPath, 0).catch(() => empty(0)));
    if (existing) resetSessionCounters(db, sessionId);
  }

  if (totals.messages === 0 && totalLines === startLine) {
    db.close();
    process.exit(0);
  }

  // Prefer the transcript's own cwd: the hook's cwd follows any `cd` Claude ran.
  const projectPath = totals.cwd ?? cwd ?? existing?.project_path ?? 'unknown';

  upsertSession(db, {
    sessionId,
    projectPath,
    date: new Date().toISOString().slice(0, 10),
    model: totals.model,
    inputTokens: totals.input,
    outputTokens: totals.output,
    cacheCreateTokens: totals.cacheCreate,
    cacheReadTokens: totals.cacheRead,
    costUsd: totals.cost,
    newLineCount: totalLines,
    transcriptPath,
  });

  db.close();
  process.exit(0);
}

main().catch(() => process.exit(0));
