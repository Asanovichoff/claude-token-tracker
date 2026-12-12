import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import {
  openDB, syncSessions, queryByDate, queryRange, queryAllTime, queryTopProjects,
  queryByProject, queryAllByModel, querySession, querySessionModels,
} from './db.js';
import { UsageTotals } from '../shared/usage.js';
import { readSessionUsage } from '../shared/session.js';

// Open the DB with sessions from older versions rebuilt and untracked
// sessions imported from ~/.claude/projects.
async function openDBForStats() {
  const db = openDB();
  await syncSessions(db);
  return db;
}

const shortModel = (m) => (m ?? '—').replace(/^claude-/, '');
// "opus-5-5 +2" — the session's most expensive model, plus how many others
const modelsLabel = (r) => r.models?.length
  ? shortModel(r.models[0].model) + (r.models.length > 1 ? ` +${r.models.length - 1}` : '')
  : shortModel(r.model);

function fmt(n) {
  if (n === null || n === undefined) return '—';
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(2)}B`;
  if (n >= 1_000_000)     return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000)         return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

function fmtCost(n) {
  if (n === null || n === undefined) return '—';
  if (n >= 1)    return `$${n.toFixed(2)}`;
  if (n >= 0.01) return `$${n.toFixed(4)}`;
  return '<$0.01';
}

function shortPath(p) {
  const home = homedir();
  return p.startsWith(home) ? '~' + p.slice(home.length) : p;
}

const HR   = '─'.repeat(72);
const HR_W = '─'.repeat(83);
const BOLD = (s) => `\x1b[1m${s}\x1b[0m`;
const DIM  = (s) => `\x1b[2m${s}\x1b[0m`;
const CYAN = (s) => `\x1b[36m${s}\x1b[0m`;
const GRN  = (s) => `\x1b[32m${s}\x1b[0m`;

function col(s, w, right = false) {
  const str = String(s ?? '—');
  return right ? str.padStart(w) : str.padEnd(w);
}

// Rows carry `cost` (USD, summed per-message costs); drop it unless asked for.
function withCost(rows, opts) {
  return opts.cost ? rows : rows.map(({ cost, ...r }) => r);
}

export async function showToday(opts = {}) {
  const db = await openDBForStats();
  const today = new Date().toISOString().slice(0, 10);
  const rows = queryByDate(db, today);
  db.close();

  if (opts.json) {
    const out = withCost(rows, opts);
    console.log(JSON.stringify(out, null, 2));
    return;
  }

  const hr = opts.cost ? HR_W : HR;
  console.log(BOLD(`\nClaude Code Token Usage  ${DIM(today)}`));
  console.log(hr);

  if (!rows.length) {
    console.log(DIM('  No sessions recorded today.'));
    console.log();
    return;
  }

  const costHdr = opts.cost ? ` ${'COST'.padStart(10)}` : '';
  console.log(BOLD(`${'PROJECT'.padEnd(40)} ${'SESS'.padStart(4)} ${'INPUT'.padStart(10)} ${'OUTPUT'.padStart(9)} ${'CACHE RD'.padStart(9)}${costHdr}`));
  console.log(hr);

  let tIn = 0, tOut = 0, tCacheRd = 0, tSess = 0, tCost = 0;
  for (const r of rows) {
    let costStr = '';
    if (opts.cost) {
      tCost += r.cost ?? 0;
      costStr = ` ${col(fmtCost(r.cost), 10, true)}`;
    }
    console.log(
      `${col(shortPath(r.project_path), 40)} ` +
      `${col(r.sessions, 4, true)} ` +
      `${col(fmt(r.input), 10, true)} ` +
      `${col(fmt(r.output), 9, true)} ` +
      `${col(fmt(r.cache_read), 9, true)}${costStr}`,
    );
    tIn      += r.input      ?? 0;
    tOut     += r.output     ?? 0;
    tCacheRd += r.cache_read ?? 0;
    tSess    += r.sessions   ?? 0;
  }

  console.log(hr);
  const totalCostStr = opts.cost ? ` ${col(fmtCost(tCost), 10, true)}` : '';
  console.log(
    BOLD(`${'TOTAL'.padEnd(40)} `) +
    BOLD(`${col(tSess, 4, true)} `) +
    CYAN(col(fmt(tIn), 10, true)) + ' ' +
    GRN(col(fmt(tOut), 9, true)) + ' ' +
    col(fmt(tCacheRd), 9, true) + totalCostStr,
  );
  console.log();
}

export async function showWeek(opts = {}) {
  const db = await openDBForStats();
  const today = new Date();
  const from = new Date(today);
  from.setDate(today.getDate() - 6);
  const rows = queryRange(db, from.toISOString().slice(0, 10), today.toISOString().slice(0, 10));
  db.close();

  if (opts.json) {
    const out = withCost(rows, opts);
    console.log(JSON.stringify(out, null, 2));
    return;
  }

  const hr = opts.cost ? HR_W : HR;
  console.log(BOLD('\nLast 7 Days'));
  console.log(hr);

  if (!rows.length) {
    console.log(DIM('  No sessions in the last 7 days.'));
    console.log();
    return;
  }

  const costHdr = opts.cost ? ` ${'COST'.padStart(10)}` : '';
  console.log(BOLD(`${'DATE'.padEnd(12)} ${'SESS'.padStart(4)} ${'PROJ'.padStart(4)} ${'INPUT'.padStart(10)} ${'OUTPUT'.padStart(9)} ${'CACHE RD'.padStart(9)}${costHdr}`));
  console.log(hr);

  let tIn = 0, tOut = 0, tSess = 0, tCost = 0;
  for (const r of rows) {
    let costStr = '';
    if (opts.cost) {
      tCost += r.cost ?? 0;
      costStr = ` ${col(fmtCost(r.cost), 10, true)}`;
    }
    console.log(
      `${col(r.date, 12)} ` +
      `${col(r.sessions, 4, true)} ` +
      `${col(r.projects, 4, true)} ` +
      `${col(fmt(r.input), 10, true)} ` +
      `${col(fmt(r.output), 9, true)} ` +
      `${col(fmt(r.cache_read), 9, true)}${costStr}`,
    );
    tIn   += r.input    ?? 0;
    tOut  += r.output   ?? 0;
    tSess += r.sessions ?? 0;
  }

  console.log(hr);
  const totalCostStr = opts.cost ? ` ${col(fmtCost(tCost), 10, true)}` : '';
  console.log(
    BOLD(`${'TOTAL'.padEnd(21)} `) +
    BOLD(col(tSess, 4, true)) + '      ' +
    CYAN(col(fmt(tIn), 10, true)) + ' ' +
    GRN(col(fmt(tOut), 9, true)) + totalCostStr,
  );
  console.log();
}

export async function showAllTime(opts = {}) {
  const db = await openDBForStats();
  const totals = queryAllTime(db);
  const projects = queryTopProjects(db, 10);
  db.close();

  if (opts.json) {
    const [t] = withCost([totals ?? {}], opts);
    const out = { totals: t, projects: withCost(projects, opts) };
    console.log(JSON.stringify(out, null, 2));
    return;
  }

  console.log(BOLD('\nAll-Time Totals'));
  console.log(HR);

  if (!totals || !totals.sessions) {
    console.log(DIM('  No sessions recorded yet.'));
    console.log();
    return;
  }

  console.log(`  Sessions:     ${BOLD(totals.sessions)}`);
  console.log(`  Projects:     ${BOLD(totals.projects)}`);
  console.log(`  Input tokens: ${CYAN(BOLD(fmt(totals.input)))}`);
  console.log(`  Output tokens:${GRN(BOLD(fmt(totals.output)))}`);
  console.log(`  Cache reads:  ${BOLD(fmt(totals.cache_read))}`);
  console.log(`  Cache creates:${BOLD(fmt(totals.cache_create))}`);
  if (opts.cost) {
    console.log(`  Est. cost:    ${BOLD(fmtCost(totals.cost))}  (API-equivalent)`);
  }

  if (projects.length) {
    console.log();
    const hr = opts.cost ? HR_W : HR;
    console.log(BOLD('By Project'));
    console.log(hr);
    const costHdr = opts.cost ? ` ${'COST'.padStart(10)}` : '';
    console.log(BOLD(`${'PROJECT'.padEnd(44)} ${'INPUT'.padStart(10)} ${'OUTPUT'.padStart(9)} ${'SESSIONS'.padStart(9)}${costHdr}`));
    console.log(hr);
    for (const p of projects) {
      let costStr = '';
      if (opts.cost) {
        costStr = ` ${col(fmtCost(p.cost), 10, true)}`;
      }
      console.log(
        `${col(shortPath(p.project_path), 44)} ` +
        `${CYAN(col(fmt(p.input), 10, true))} ` +
        `${GRN(col(fmt(p.output), 9, true))} ` +
        `${col(p.sessions, 9, true)}${costStr}`,
      );
    }
  }
  console.log();
}

export async function showProject(projectPath, opts = {}) {
  const resolved = projectPath.replace(/^~/, homedir());
  const db = await openDBForStats();
  const rows = queryByProject(db, resolved);
  db.close();

  if (opts.json) {
    const out = withCost(rows, opts);
    console.log(JSON.stringify(out, null, 2));
    return;
  }

  // DATE(12) + SESSION(12) + INPUT(10) + OUTPUT(9) + CACHE_RD(9) + MODEL(20) + REPLAY(6) + spaces = 84, +cost(11) = 95
  const hr = opts.cost ? '─'.repeat(95) : '─'.repeat(84);
  console.log(BOLD(`\nProject: ${shortPath(resolved)}`));
  console.log(hr);

  if (!rows.length) {
    console.log(DIM('  No sessions recorded for this project.'));
    console.log();
    return;
  }

  const costHdr = opts.cost ? ` ${'COST'.padStart(10)}` : '';
  console.log(BOLD(`${'DATE'.padEnd(12)} ${'SESSION'.padEnd(12)} ${'INPUT'.padStart(10)} ${'OUTPUT'.padStart(9)} ${'CACHE RD'.padStart(9)} ${'MODEL'.padEnd(20)} ${'REPLAY'.padEnd(6)}${costHdr}`));
  console.log(hr);

  let tIn = 0, tOut = 0, tCost = 0;
  for (const r of rows) {
    let costStr = '';
    if (opts.cost) {
      tCost += r.cost ?? 0;
      costStr = ` ${col(fmtCost(r.cost), 10, true)}`;
    }
    const replayStr = r.transcript_path ? GRN('yes') : DIM('no');
    console.log(
      `${col(r.date, 12)} ` +
      `${col(r.session_id.slice(0, 8) + '…', 12)} ` +
      `${CYAN(col(fmt(r.input), 10, true))} ` +
      `${GRN(col(fmt(r.output), 9, true))} ` +
      `${col(fmt(r.cache_read), 9, true)} ` +
      `${col(modelsLabel(r), 20)} ` +
      `${replayStr}${costStr}`,
    );
    tIn  += r.input  ?? 0;
    tOut += r.output ?? 0;
  }

  console.log(hr);
  const totalCostStr = opts.cost ? ` ${col(fmtCost(tCost), 10, true)}` : '';
  console.log(
    BOLD(`${'TOTAL'.padEnd(25)} `) +
    CYAN(BOLD(col(fmt(tIn), 10, true))) + ' ' +
    GRN(BOLD(col(fmt(tOut), 9, true))) + totalCostStr,
  );
  console.log();
}

export async function showByModel(opts = {}) {
  const db = await openDBForStats();
  const rows = queryAllByModel(db);
  db.close();

  if (opts.json) {
    const out = withCost(rows, opts);
    console.log(JSON.stringify(out, null, 2));
    return;
  }

  const hr = '─'.repeat(opts.cost ? 89 : 78);
  console.log(BOLD('\nBy Model  (all time)'));
  console.log(hr);

  if (!rows.length) {
    console.log(DIM('  No sessions recorded yet.'));
    console.log();
    return;
  }

  const costHdr = opts.cost ? ` ${'COST'.padStart(10)}` : '';
  console.log(BOLD(`${'MODEL'.padEnd(26)} ${'SESS'.padStart(4)} ${'CALLS'.padStart(5)} ${'INPUT'.padStart(10)} ${'OUTPUT'.padStart(9)} ${'CACHE WR'.padStart(9)} ${'CACHE RD'.padStart(9)}${costHdr}`));
  console.log(hr);

  let tCost = 0;
  for (const r of rows) {
    let costStr = '';
    if (opts.cost) {
      tCost += r.cost ?? 0;
      costStr = ` ${col(fmtCost(r.cost), 10, true)}`;
    }
    console.log(
      `${col(r.model ?? '—', 26)} ` +
      `${col(r.sessions, 4, true)} ` +
      `${col(r.calls || '—', 5, true)} ` +
      `${CYAN(col(fmt(r.input), 10, true))} ` +
      `${GRN(col(fmt(r.output), 9, true))} ` +
      `${col(fmt(r.cache_create), 9, true)} ` +
      `${col(fmt(r.cache_read), 9, true)}${costStr}`,
    );
  }

  if (opts.cost) {
    console.log(hr);
    console.log(BOLD(`${'TOTAL'.padEnd(77)} ${col(fmtCost(tCost), 10, true)}`));
  }
  console.log();
}

export async function showReplay(sessionId) {
  const db = await openDBForStats();
  const session = querySession(db, sessionId);
  db.close();

  if (!session) {
    console.error(`Session not found: ${sessionId}`);
    process.exit(1);
  }
  if (!session.transcript_path) {
    console.error('Transcript path not recorded for this session (was it recorded before tracking was enabled?)');
    process.exit(1);
  }

  let content;
  try {
    content = readFileSync(session.transcript_path, 'utf8');
  } catch {
    console.error(`Could not read transcript: ${session.transcript_path}`);
    process.exit(1);
  }

  const totals = new UsageTotals();
  const turns = [];
  for (const line of content.split('\n')) {
    if (!line.trim()) continue;
    let obj;
    try { obj = JSON.parse(line); } catch { continue; }
    const u = totals.add(obj);
    if (u) turns.push(u);
  }

  console.log(BOLD(`\nSession ${sessionId.slice(0, 8)}…  ${shortPath(session.project_path)}`));
  console.log(HR);

  if (!turns.length) {
    console.log(DIM('  No API calls found in transcript.'));
    console.log();
    return;
  }

  console.log(BOLD(`${'TURN'.padStart(4)} ${'MODEL'.padEnd(14)} ${'INPUT'.padStart(8)} ${'OUTPUT'.padStart(8)} ${'CACHE RD'.padStart(9)} ${'CUMUL IN'.padStart(9)} ${'CUMUL OUT'.padStart(9)} ${'COST'.padStart(8)}`));
  console.log(HR);

  let cumulIn = 0, cumulOut = 0;
  for (let i = 0; i < turns.length; i++) {
    const t = turns[i];
    cumulIn  += t.input;
    cumulOut += t.output;
    console.log(
      `${col(i + 1, 4, true)} ` +
      `${col(shortModel(t.model).slice(0, 14), 14)} ` +
      `${CYAN(col(fmt(t.input), 8, true))} ` +
      `${GRN(col(fmt(t.output), 8, true))} ` +
      `${col(fmt(t.cacheRead), 9, true)} ` +
      `${col(fmt(cumulIn), 9, true)} ` +
      `${col(fmt(cumulOut), 9, true)} ` +
      `${col(fmtCost(t.cost), 8, true)}`,
    );
  }

  console.log(HR);
  console.log(DIM(`  ${turns.length} main-thread API call${turns.length === 1 ? '' : 's'} · ${fmtCost(totals.cost)} (API-equivalent)`));
  printSessionModels(await sessionModelsFor(session));
  console.log();
}

// Whole-session usage per model (main thread, subagents, background calls),
// fresh from the session's files, or the stored rows if they're gone.
async function sessionModelsFor(session) {
  try {
    const { usage } = await readSessionUsage(session.transcript_path);
    return usage.models().map(m => ({ ...m, cache_read: m.cacheRead, cache_create: m.cacheCreate }));
  } catch {
    const db = openDB();
    try { return querySessionModels(db, session.session_id); } finally { db.close(); }
  }
}

function printSessionModels(models) {
  if (!models.length) return;
  console.log();
  console.log(BOLD('Whole session by model') + DIM('  (incl. subagents and background calls)'));
  console.log(HR);
  console.log(BOLD(`${'MODEL'.padEnd(26)} ${'CALLS'.padStart(5)} ${'INPUT'.padStart(10)} ${'OUTPUT'.padStart(9)} ${'CACHE RD'.padStart(9)} ${'COST'.padStart(9)}`));
  console.log(HR);
  for (const m of models) {
    const mark = m.source === 'claude-code' ? ' *' : m.source === 'estimate' ? ' ~' : '';
    console.log(
      `${col(shortModel(m.model) + mark, 26)} ` +
      `${col(m.calls || '—', 5, true)} ` +
      `${CYAN(col(fmt(m.input), 10, true))} ` +
      `${GRN(col(fmt(m.output), 9, true))} ` +
      `${col(fmt(m.cache_read), 9, true)} ` +
      `${col(fmtCost(m.cost), 9, true)}`,
    );
  }
  if (models.some(m => m.source === 'claude-code')) {
    console.log(DIM("  * Claude Code's own running totals (include calls not logged in transcripts)"));
  }
  if (models.some(m => m.source === 'estimate')) console.log(DIM('  ~ estimated: transcript no longer available'));
}
