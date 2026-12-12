// Stop hook — runs as a plain Node.js subprocess (NOT inside Electron/VSCode).
// Claude Code pipes JSON to stdin at the end of every turn.
// Uses node:sqlite (Node 22.5+ built-in, works in plain Node). Bundled by
// esbuild into dist/hook.js together with db.ts and the shared/ modules.

import { openDB, getSession, upsertSession, resetSessionCounters } from './db';
import { readTranscriptUsage, UsageTotals } from '../../shared/usage.js';

function readStdin(): Promise<string> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    process.stdin.on('data', (d: Buffer) => chunks.push(d));
    process.stdin.on('end', () => resolve(Buffer.concat(chunks).toString()));
    setTimeout(() => resolve('{}'), 3000);
  });
}

async function main(): Promise<void> {
  const raw = await readStdin();

  let input: Record<string, string>;
  try { input = JSON.parse(raw); }
  catch { process.exit(0); }

  const { session_id: sessionId, transcript_path: transcriptPath, cwd } = input;
  if (!sessionId || !transcriptPath) process.exit(0);

  const db = openDB();
  const existing = getSession(db, sessionId);
  const startLine = existing?.last_line_count ?? 0;

  const empty = (lines: number) => ({ totals: new UsageTotals(), totalLines: lines });
  let { totals, totalLines } = await readTranscriptUsage(transcriptPath, startLine).catch(() => empty(startLine));

  // Guard: file compacted (line count shrank) — reprocess from start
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
