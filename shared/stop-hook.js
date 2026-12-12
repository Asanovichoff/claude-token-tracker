// Claude Code Stop hook, shared by the CLI (src/hook.js) and the VSCode
// extension (bundled into dist/hook.js). Claude Code pipes JSON with
// session_id, transcript_path and cwd to stdin at the end of every turn.
// The session is recomputed from all of its files and replaced in the DB.

import { openDB, getSession, writeSession } from './db.js';
import { readSessionUsage } from './session.js';

function readStdin() {
  return new Promise((resolve) => {
    const chunks = [];
    process.stdin.on('data', (d) => chunks.push(d));
    process.stdin.on('end', () => resolve(Buffer.concat(chunks).toString()));
    // If stdin closes immediately (e.g. testing without pipe), resolve empty
    setTimeout(() => resolve('{}'), 3000);
  });
}

export async function runStopHook() {
  let input;
  try { input = JSON.parse(await readStdin()); } catch { return; }

  const { session_id: sessionId, transcript_path: transcriptPath, cwd } = input ?? {};
  if (!sessionId || !transcriptPath) return;

  let read;
  try { read = await readSessionUsage(transcriptPath); } catch { return; }
  if (read.usage.models().length === 0) return;

  const db = openDB();
  try {
    const existing = getSession(db, sessionId);
    writeSession(db, {
      sessionId,
      // Prefer the transcript's own cwd: the hook's cwd follows any `cd` Claude ran.
      projectPath: read.usage.cwd ?? cwd ?? existing?.project_path ?? 'unknown',
      date: new Date().toISOString().slice(0, 10),
      transcriptPath,
      mainLines: read.mainLines,
      usage: read.usage,
    });
  } finally {
    db.close();
  }
}
