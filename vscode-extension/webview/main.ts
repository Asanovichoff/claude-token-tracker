// Webview script — runs in the browser context inside VSCode's sandbox.
// Communicates with the extension host via acquireVsCodeApi().postMessage().

declare function acquireVsCodeApi(): {
  postMessage(msg: unknown): void;
  getState(): unknown;
  setState(state: unknown): void;
};

interface ProjectRow { project_path: string; input: number; output: number; cache_create: number; cache_read: number; cost: number; sessions: number; }
interface DayRow { date: string; input: number; output: number; cache_create: number; cache_read: number; cost: number; sessions: number; projects: number; }
interface AllTimeRow { input: number; output: number; cache_create: number; cache_read: number; cost: number; sessions: number; projects: number; }
interface ModelRow { model: string | null; input: number; output: number; cache_create: number; cache_read: number; cost: number; sessions: number; calls?: number; }
interface LiveModel { model: string; input: number; output: number; cacheCreate: number; cacheRead: number; cost: number; calls: number; source: 'counted' | 'claude-code'; }
interface LiveCounts { sessionId: string; inputTokens: number; outputTokens: number; cacheCreateTokens: number; cacheReadTokens: number; costUsd: number; model: string | null; turnCount: number; models?: LiveModel[]; }
interface DashboardData { today: ProjectRow[]; week: DayRow[]; allTime: AllTimeRow | undefined; topProjects: ProjectRow[]; byModel: ModelRow[]; todayDate: string; }

const vscodeApi = acquireVsCodeApi();

// ── Formatting helpers ────────────────────────────────────────────────────────

function fmtT(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}K`;
  return `${n}`;
}

function fmtC(usd: number | undefined): string {
  // !(>=) also covers undefined/NaN, e.g. state saved by an older version
  if (!(usd !== undefined && usd >= 0.01)) return '<$0.01';
  return `$${usd.toFixed(2)}`;
}

function shortPath(p: string): string {
  const home = p.match(/^\/[^/]+\/[^/]+/)?.[0] ?? '';
  return p.startsWith(home) ? '~' + p.slice(home.length) : p;
}

function e(tag: string, attrs: Record<string, string> = {}, children: (Node | string)[] = []): HTMLElement {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  for (const c of children) el.append(c);
  return el;
}

// ── State ─────────────────────────────────────────────────────────────────────

// Restore what was shown last time so reopening the view is instant;
// fresh data follows once the extension answers the 'ready' message.
interface SavedState { dashboard: DashboardData | null; live: LiveCounts | null; activeTab: string; }
const saved = vscodeApi.getState() as SavedState | undefined;

let dashboard: DashboardData | null = saved?.dashboard ?? null;
let live: LiveCounts | null = saved?.live ?? null;
let activeTab = saved?.activeTab ?? 'today';

function saveState(): void {
  vscodeApi.setState({ dashboard, live, activeTab } satisfies SavedState);
}

// ── Render ────────────────────────────────────────────────────────────────────

function render(): void {
  renderContent();
  renderLiveBar();
}

function renderContent(): void {
  const content = document.getElementById('content')!;
  content.innerHTML = '';

  if (activeTab === 'session') {
    content.append(renderSession());
    return;
  }
  if (!dashboard) {
    content.append(e('div', { class: 'empty' }, ['Loading…']));
    return;
  }

  switch (activeTab) {
    case 'today':   content.append(renderToday(dashboard)); break;
    case 'week':    content.append(renderWeek(dashboard)); break;
    case 'alltime': content.append(renderAllTime(dashboard)); break;
    case 'model':   content.append(renderByModel(dashboard)); break;
  }
}

function projectTable(rows: ProjectRow[]): HTMLElement {
  const wrap = document.createDocumentFragment();

  const thead = e('thead', {}, [
    e('tr', {}, [
      e('th', {}, ['Project']),
      e('th', {}, ['Sess']),
      e('th', {}, ['Input']),
      e('th', {}, ['Output']),
      e('th', {}, ['Cache']),
      e('th', { class: 'cost' }, ['Cost']),
    ]),
  ]);

  const tbody = document.createElement('tbody');
  let totalIn = 0, totalOut = 0, totalC = 0, totalCr = 0, totalSess = 0, totalCost = 0;

  for (const row of rows) {
    const cost = row.cost;
    totalIn += row.input; totalOut += row.output; totalC += row.cache_create; totalCr += row.cache_read;
    totalSess += row.sessions; totalCost += cost;
    tbody.append(e('tr', {}, [
      e('td', { title: row.project_path }, [shortPath(row.project_path)]),
      e('td', {}, [`${row.sessions}`]),
      e('td', {}, [fmtT(row.input)]),
      e('td', {}, [fmtT(row.output)]),
      e('td', {}, [fmtT(row.cache_read)]),
      e('td', { class: 'cost' }, [fmtC(cost)]),
    ]));
  }

  tbody.append(e('tr', { class: 'total-row' }, [
    e('td', {}, ['TOTAL']),
    e('td', {}, [`${totalSess}`]),
    e('td', {}, [fmtT(totalIn)]),
    e('td', {}, [fmtT(totalOut)]),
    e('td', {}, [fmtT(totalCr)]),
    e('td', { class: 'cost' }, [fmtC(totalCost)]),
  ]));

  const table = e('table', {});
  table.append(thead, tbody);
  const container = document.createElement('div');
  container.append(table);
  return container;
}

function shortModel(m: string): string {
  return m.replace(/^claude-/, '');
}

// The session the status bar follows, per model, from live data.
function renderSession(): HTMLElement {
  const wrap = document.createElement('div');
  const models = live?.models ?? [];
  if (!live || models.length === 0) {
    wrap.append(e('div', { class: 'section-title' }, ['Current session']));
    wrap.append(e('div', { class: 'empty' }, ['No Claude Code activity in the followed session yet.']));
    return wrap;
  }
  wrap.append(e('div', { class: 'section-title', title: live.sessionId }, [`Session ${live.sessionId.slice(0, 8)}…`]));

  const thead = e('thead', {}, [
    e('tr', {}, [
      e('th', {}, ['Model']),
      e('th', {}, ['Calls']),
      e('th', {}, ['Input']),
      e('th', {}, ['Output']),
      e('th', {}, ['Cache']),
      e('th', { class: 'cost' }, ['Cost']),
    ]),
  ]);
  const tbody = document.createElement('tbody');
  let anyReported = false;
  for (const m of models) {
    const reported = m.source === 'claude-code';
    anyReported ||= reported;
    tbody.append(e('tr', {}, [
      e('td', { title: m.model }, [shortModel(m.model) + (reported ? ' *' : '')]),
      e('td', {}, [m.calls ? `${m.calls}` : '—']),
      e('td', {}, [fmtT(m.input + m.cacheRead + m.cacheCreate)]),
      e('td', {}, [fmtT(m.output)]),
      e('td', { title: `read ${m.cacheRead} · write ${m.cacheCreate}` }, [fmtT(m.cacheRead)]),
      e('td', { class: 'cost' }, [fmtC(m.cost)]),
    ]));
  }
  if (models.length > 1) {
    tbody.append(e('tr', { class: 'total-row' }, [
      e('td', {}, ['TOTAL']),
      e('td', {}, [`${live.turnCount}`]),
      e('td', {}, [fmtT(live.inputTokens + live.cacheReadTokens + live.cacheCreateTokens)]),
      e('td', {}, [fmtT(live.outputTokens)]),
      e('td', {}, [fmtT(live.cacheReadTokens)]),
      e('td', { class: 'cost' }, [fmtC(live.costUsd)]),
    ]));
  }
  const table = e('table', {});
  table.append(thead, tbody);
  wrap.append(table);

  const notes = ['Input includes cached input (reads and writes). Includes subagents and logged background calls.'];
  if (anyReported) notes.push('* From Claude Code\'s own running totals, which also cover calls not written to any log (e.g. session titles).');
  for (const n of notes) wrap.append(e('div', { class: 'note' }, [n]));
  return wrap;
}

function renderToday(d: DashboardData): HTMLElement {
  const wrap = document.createElement('div');
  const title = e('div', { class: 'section-title' }, [`Today · ${d.todayDate}`]);
  wrap.append(title);
  if (d.today.length === 0) {
    wrap.append(e('div', { class: 'empty' }, ['No sessions today yet.']));
  } else {
    wrap.append(projectTable(d.today));
  }
  return wrap;
}

function renderWeek(d: DashboardData): HTMLElement {
  const wrap = document.createElement('div');
  wrap.append(e('div', { class: 'section-title' }, ['Last 7 days']));

  if (d.week.length === 0) {
    wrap.append(e('div', { class: 'empty' }, ['No sessions in the last 7 days.']));
    return wrap;
  }

  const thead = e('thead', {}, [
    e('tr', {}, [
      e('th', {}, ['Date']),
      e('th', {}, ['Sess']),
      e('th', {}, ['Projects']),
      e('th', {}, ['Input']),
      e('th', {}, ['Output']),
      e('th', { class: 'cost' }, ['Cost']),
    ]),
  ]);

  const tbody = document.createElement('tbody');
  for (const row of d.week) {
    const cost = row.cost;
    tbody.append(e('tr', {}, [
      e('td', {}, [row.date]),
      e('td', {}, [`${row.sessions}`]),
      e('td', {}, [`${row.projects}`]),
      e('td', {}, [fmtT(row.input)]),
      e('td', {}, [fmtT(row.output)]),
      e('td', { class: 'cost' }, [fmtC(cost)]),
    ]));
  }

  const table = e('table', {});
  table.append(thead, tbody);
  wrap.append(table);
  return wrap;
}

function renderAllTime(d: DashboardData): HTMLElement {
  const wrap = document.createElement('div');
  wrap.append(e('div', { class: 'section-title' }, ['All time']));

  if (d.allTime) {
    const at = d.allTime;
    const cost = at.cost;
    const grid = e('div', { class: 'stat-grid' }, [
      e('div', { class: 'stat-card' }, [e('div', { class: 'label' }, ['Sessions']), e('div', { class: 'value' }, [`${at.sessions}`])]),
      e('div', { class: 'stat-card' }, [e('div', { class: 'label' }, ['Projects']), e('div', { class: 'value' }, [`${at.projects}`])]),
      e('div', { class: 'stat-card' }, [e('div', { class: 'label' }, ['Total input']), e('div', { class: 'value' }, [fmtT(at.input + at.cache_read)])]),
      e('div', { class: 'stat-card' }, [e('div', { class: 'label' }, ['Est. cost']), e('div', { class: 'value cost' }, [fmtC(cost)])]),
    ]);
    wrap.append(grid);
  }

  wrap.append(e('div', { class: 'section-title' }, ['Top projects']));
  if (d.topProjects.length > 0) {
    wrap.append(projectTable(d.topProjects));
  } else {
    wrap.append(e('div', { class: 'empty' }, ['No data yet.']));
  }

  return wrap;
}

function renderByModel(d: DashboardData): HTMLElement {
  const wrap = document.createElement('div');
  wrap.append(e('div', { class: 'section-title' }, ['By model']));

  if (d.byModel.length === 0) {
    wrap.append(e('div', { class: 'empty' }, ['No data yet.']));
    return wrap;
  }

  const thead = e('thead', {}, [
    e('tr', {}, [
      e('th', {}, ['Model']),
      e('th', {}, ['Sess']),
      e('th', {}, ['Input']),
      e('th', {}, ['Output']),
      e('th', { class: 'cost' }, ['Cost']),
    ]),
  ]);

  const tbody = document.createElement('tbody');
  for (const row of d.byModel) {
    const cost = row.cost;
    tbody.append(e('tr', {}, [
      e('td', { title: row.model ?? 'unknown' }, [row.model ?? 'unknown']),
      e('td', {}, [`${row.sessions}`]),
      e('td', {}, [fmtT(row.input)]),
      e('td', {}, [fmtT(row.output)]),
      e('td', { class: 'cost' }, [fmtC(cost)]),
    ]));
  }

  const table = e('table', {});
  table.append(thead, tbody);
  wrap.append(table);
  return wrap;
}

function renderLiveBar(): void {
  const bar = document.getElementById('live-bar')!;
  if (!live || (live.inputTokens === 0 && live.outputTokens === 0 && live.cacheReadTokens === 0)) {
    bar.classList.add('hidden');
    return;
  }
  bar.classList.remove('hidden');
  const totalIn = live.inputTokens + live.cacheReadTokens;
  const cost = live.costUsd ?? 0;
  bar.innerHTML = `<span><span class="live-dot"></span>Live session</span>
    <span>${fmtT(totalIn)} in · ${fmtT(live.outputTokens)} out · ${fmtC(cost)}</span>`;
}

// ── Event handling ────────────────────────────────────────────────────────────

document.querySelectorAll<HTMLButtonElement>('.tab').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
    btn.classList.add('active');
    activeTab = btn.dataset['tab'] ?? 'today';
    saveState();
    renderContent();
  });
});

document.getElementById('refresh-btn')?.addEventListener('click', () => {
  vscodeApi.postMessage({ type: 'refresh' });
});

window.addEventListener('message', (event: MessageEvent<{ type: string; data?: DashboardData; counts?: LiveCounts }>) => {
  const msg = event.data;
  if (msg.type === 'dashboard' && msg.data) {
    dashboard = msg.data;
    saveState();
    render();
  } else if (msg.type === 'live' && msg.counts) {
    live = msg.counts;
    saveState();
    renderLiveBar();
    if (activeTab === 'session') renderContent();
  }
});

// Initial paint from saved state (or "Loading…"), then ask for data.
document.querySelectorAll<HTMLButtonElement>('.tab').forEach(t =>
  t.classList.toggle('active', t.dataset['tab'] === activeTab));
render();
vscodeApi.postMessage({ type: 'ready' });
