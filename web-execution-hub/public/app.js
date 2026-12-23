(() => {
  'use strict';

  const state = { hub: null, active: 'overview', status: {}, tests: {}, selected: {}, inputs: {}, history: {}, search: {} };
  const socket = io();
  const view = document.getElementById('view');

  // ---------- helpers ----------
  function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') node.className = v;
      else if (k === 'text') node.textContent = v;
      else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, v === true ? '' : v);
    }
    for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) node.append(c instanceof Node ? c : document.createTextNode(String(c)));
    return node;
  }

  async function api(url, body) {
    const res = await fetch(url, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : undefined);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    return data;
  }

  const nf = new Intl.NumberFormat();
  function duration(ms) {
    if (!ms && ms !== 0) return '—';
    const s = Math.round(ms / 1000);
    const m = Math.floor(s / 60);
    return m ? `${m}m ${String(s % 60).padStart(2, '0')}s` : `${s}s`;
  }
  function when(iso) {
    if (!iso) return '—';
    return new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  }
  function toast(message) {
    const t = el('div', { class: 'toast', role: 'status', text: message });
    document.body.append(t);
    setTimeout(() => t.remove(), 3500);
  }
  function rail(passed = 0, failed = 0, skipped = 0, big = false) {
    const total = passed + failed + skipped;
    const pct = (n) => (total ? `${(n / total) * 100}%` : '0%');
    return el('div', { class: `rail${big ? ' big' : ''}`, role: 'img', 'aria-label': `${passed} passed, ${failed} failed, ${skipped} skipped` },
      el('span', { class: 'p', style: `width:${pct(passed)}` }),
      el('span', { class: 'f', style: `width:${pct(failed)}` }),
      el('span', { class: 's', style: `width:${pct(skipped)}` }));
  }
  const project = (id) => state.hub.projects.find((p) => p.id === id);
  function stateOf(p) {
    if (p.error) return 'error';
    if (p.kind !== 'suite') return 'idle';
    if ((state.status[p.id] && state.status[p.id].running)) return 'running';
    return p.lastRun ? p.lastRun.status.toLowerCase() : 'idle';
  }
  const stateLabel = { running: 'Running', passed: 'Last run passed', failed: 'Last run failed', stopped: 'Last run stopped', idle: 'Not run yet', error: 'Needs setup' };

  // ---------- data ----------
  async function loadHub() {
    state.hub = await api('/api/hub');
    document.getElementById('hub-title').textContent = state.hub.title || 'Web Execution Hub';
    document.getElementById('hub-subtitle').textContent = state.hub.subtitle || '';
    document.title = state.hub.title || 'Web Execution Hub';
    const mobile = document.getElementById('mobile-link');
    if (state.hub.mobileDashboardUrl) { mobile.href = state.hub.mobileDashboardUrl; mobile.hidden = false; }
    await Promise.all(state.hub.projects.filter((p) => p.kind === 'suite' && !p.error).map(async (p) => {
      state.status[p.id] = await api(`/api/projects/${p.id}/status`).catch(() => ({ running: false, log: [] }));
      state.inputs[p.id] ||= Object.fromEntries(p.inputs.map((i) => [i.id, i.default]));
      state.selected[p.id] ||= new Set();
    }));
  }

  async function loadTests(p) {
    const qs = new URLSearchParams(state.inputs[p.id]).toString();
    try {
      state.tests[p.id] = (await api(`/api/projects/${p.id}/tests?${qs}`)).tests;
    } catch (e) {
      state.tests[p.id] = [];
      toast(e.message);
    }
    const available = new Set(state.tests[p.id]);
    state.selected[p.id] = new Set([...state.selected[p.id]].filter((t) => available.has(t)));
  }

  async function loadHistory(p) {
    state.history[p.id] = await api(`/api/projects/${p.id}/history`).catch(() => []);
  }

  // ---------- tabs & routing ----------
  function renderTabs() {
    const tabs = document.getElementById('tabs');
    const make = (id, label, dotState) => el('button', {
      class: 'tab', role: 'tab', 'aria-selected': String(state.active === id),
      onclick: () => { location.hash = id; },
    }, dotState ? el('span', { class: `dot ${dotState}`, 'aria-hidden': 'true' }) : null, label);
    tabs.replaceChildren(make('overview', 'Overview'), ...state.hub.projects.map((p) => make(p.id, p.name, stateOf(p))));
  }

  async function route() {
    const id = decodeURIComponent(location.hash.slice(1)) || 'overview';
    state.active = id === 'overview' || project(id) ? id : 'overview';
    renderTabs();
    const p = project(state.active);
    if (state.active === 'overview') await loadOverview();
    if (p && p.kind === 'suite' && !p.error) {
      if (!state.tests[p.id]) await loadTests(p);
      await loadHistory(p);
    }
    render();
    view.focus({ preventScroll: true });
  }

  function render() {
    if (state.active === 'overview') return renderOverview();
    const p = project(state.active);
    if (p.error) return renderSetup(p);
    if (p.kind !== 'suite') return renderLink(p);
    renderProject(p);
  }

  // ---------- overview ----------
  const RANGES = [{ id: '7', label: '7 days', days: 7 }, { id: '30', label: '30 days', days: 30 }, { id: 'all', label: 'All time', days: null }];
  const DAY = 86400000;
  state.range = (() => { try { return localStorage.getItem('hub.range') || '7'; } catch { return '7'; } })();
  state.chartView = 'chart';

  async function loadOverview() {
    try { state.overview = await api('/api/overview'); } catch (e) { state.overview = state.overview || { runs: [], tools: {}, error: e.message }; }
  }

  const pct = (p, t) => (t ? Math.round((p / t) * 1000) / 10 : null);
  const fmtPct = (v) => (v === null || v === undefined ? '—' : `${v % 1 ? v.toFixed(1) : v}%`);
  function ago(iso) {
    if (!iso) return '—';
    const s = Math.max(0, (Date.now() - new Date(iso)) / 1000);
    if (s < 60) return 'just now';
    if (s < 3600) return `${Math.floor(s / 60)} min ago`;
    if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
    if (s < 86400 * 7) return `${Math.floor(s / 86400)} d ago`;
    return when(iso);
  }
  function sum(runs) {
    const t = runs.reduce((a, r) => ({ passed: a.passed + (r.passed || 0), failed: a.failed + (r.failed || 0), skipped: a.skipped + (r.skipped || 0), ms: a.ms + (r.durationMs || 0) }), { passed: 0, failed: 0, skipped: 0, ms: 0 });
    t.total = t.passed + t.failed + t.skipped;
    t.rate = pct(t.passed, t.passed + t.failed);
    t.runs = runs.length;
    t.avgMs = runs.length ? t.ms / runs.length : null;
    t.failedRuns = runs.filter((r) => r.status === 'Failed').length;
    return t;
  }
  function svg(tag, attrs = {}, ...children) {
    const n = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [k, v] of Object.entries(attrs)) if (v !== null && v !== undefined) n.setAttribute(k, v);
    for (const c of children.flat()) if (c) n.append(c);
    return n;
  }

  function kpi(label, value, sub, delta, { goodWhenUp = true, unit = '' } = {}) {
    let d = null;
    if (delta !== null && delta !== undefined && isFinite(delta) && Math.abs(delta) >= 0.05) {
      const up = delta > 0;
      d = el('span', { class: `delta ${up === goodWhenUp ? 'good' : 'bad'}`, title: 'Change against the previous period of the same length' },
        `${up ? '▲' : '▼'} ${nf.format(Math.abs(Math.round(delta * 10) / 10))}${unit}`);
    }
    return el('div', { class: 'kpi' }, el('span', { class: 'kpi-label', text: label }), el('b', { class: 'kpi-value', text: value }), el('span', { class: 'kpi-sub' }, d, sub ? el('span', { text: sub }) : null));
  }

  function trendChart(runs, days) {
    // One bar per day; "All time" spans from the first run (at least 14 days, at most 90).
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const first = runs.length ? new Date(Math.min(...runs.map((r) => new Date(r.finishedAt || r.startedAt)))) : new Date(today);
    first.setHours(0, 0, 0, 0);
    const n = days || Math.min(90, Math.max(14, Math.round((today - first) / DAY) + 1));
    const buckets = Array.from({ length: n }, (_, i) => ({ date: new Date(today - (n - 1 - i) * DAY), passed: 0, failed: 0, skipped: 0, runs: 0 }));
    for (const r of runs) {
      const d = new Date(r.finishedAt || r.startedAt); d.setHours(0, 0, 0, 0);
      const b = buckets[n - 1 - Math.round((today - d) / DAY)];
      if (b) { b.passed += r.passed || 0; b.failed += r.failed || 0; b.skipped += r.skipped || 0; b.runs++; }
    }
    const dayLabel = (d) => d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

    if (state.chartView === 'table') {
      const rows = buckets.filter((b) => b.runs).reverse();
      return el('div', { class: 'table-wrap' }, rows.length ? el('table', { class: 'compact' },
        el('thead', {}, el('tr', {}, ['Day', 'Runs', 'Passed', 'Failed', 'Skipped', 'Pass rate'].map((h, i) => el('th', { class: i ? 'num' : null, text: h })))),
        el('tbody', {}, rows.map((b) => el('tr', {}, el('td', { text: dayLabel(b.date) }), el('td', { class: 'num', text: b.runs }), el('td', { class: 'num', text: nf.format(b.passed) }), el('td', { class: 'num', text: nf.format(b.failed) }), el('td', { class: 'num', text: nf.format(b.skipped) }), el('td', { class: 'num', text: fmtPct(pct(b.passed, b.passed + b.failed)) })))))
        : el('p', { class: 'hint', text: 'No runs in this period.' }));
    }

    const W = 720, H = 220, L = 40, R = 8, T = 10, B = 26;
    const max = Math.max(4, ...buckets.map((b) => b.passed + b.failed + b.skipped));
    const step = Math.pow(10, Math.floor(Math.log10(max)));
    const tick = [1, 2, 5, 10].map((m) => m * step).find((s) => max / s <= 4) || step * 10;
    const top = Math.ceil(max / tick) * tick;
    const y = (v) => T + (H - T - B) * (1 - v / top);
    const slot = (W - L - R) / n;
    const bw = Math.max(2, Math.min(28, slot * 0.62));
    const g = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart', role: 'img', 'aria-label': `Tests per day over the last ${n} days: passed, failed and skipped` });
    for (let v = 0; v <= top; v += tick) {
      g.append(svg('line', { x1: L, x2: W - R, y1: y(v), y2: y(v), class: v ? 'grid' : 'axis' }));
      g.append(svg('text', { x: L - 8, y: y(v) + 4, class: 'tick', 'text-anchor': 'end' }, document.createTextNode(nf.format(v))));
    }
    const every = Math.ceil(n / 7);
    const tip = el('div', { class: 'chart-tip', hidden: true });
    const hits = [];
    buckets.forEach((b, i) => {
      const x = L + i * slot + (slot - bw) / 2;
      let base = 0;
      const segs = [['p', b.passed], ['f', b.failed], ['s', b.skipped]].filter(([, v]) => v > 0);
      segs.forEach(([cls, v], k) => {
        const y1 = y(base + v), y0 = y(base);
        const gap = k > 0 ? 2 : 0; // surface gap between stacked segments
        const h = Math.max(1, y0 - y1 - gap);
        const r = Math.min(4, bw / 2, h);
        const x2 = x + bw, yt = y0 - gap - h, yb = y0 - gap;
        const d = k === segs.length - 1
          ? `M${x},${yb}V${yt + r}Q${x},${yt} ${x + r},${yt}H${x2 - r}Q${x2},${yt} ${x2},${yt + r}V${yb}Z`
          : `M${x},${yb}V${yt}H${x2}V${yb}Z`;
        g.append(svg('path', { d, class: `bar ${cls}` }));
        base += v;
      });
      if (i % every === (n - 1) % every) g.append(svg('text', { x: x + bw / 2, y: H - 8, class: 'tick', 'text-anchor': 'middle' }, document.createTextNode(dayLabel(b.date))));
      const hit = svg('rect', { x: L + i * slot, y: T, width: slot, height: H - T - B, class: 'hit' });
      hit.addEventListener('mouseenter', () => {
        tip.replaceChildren(el('b', { text: b.date.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' }) }),
          b.runs ? el('div', {},
            el('div', { class: 'tip-row' }, el('i', { class: 'sw p' }), 'Passed', el('span', { text: nf.format(b.passed) })),
            el('div', { class: 'tip-row' }, el('i', { class: 'sw f' }), 'Failed', el('span', { text: nf.format(b.failed) })),
            b.skipped ? el('div', { class: 'tip-row' }, el('i', { class: 'sw s' }), 'Skipped', el('span', { text: nf.format(b.skipped) })) : null,
            el('div', { class: 'tip-foot', text: `${b.runs} run${b.runs > 1 ? 's' : ''} · ${fmtPct(pct(b.passed, b.passed + b.failed))} pass rate` }))
            : el('div', { class: 'tip-foot', text: 'No runs' }));
        tip.hidden = false;
        const left = ((L + i * slot + slot / 2) / W) * 100;
        tip.style.left = `${left}%`;
        tip.classList.toggle('flip', left > 65);
        hits.forEach((h) => h.classList.remove('on'));
        hit.classList.add('on');
      });
      hits.push(hit);
    });
    g.append(...hits);
    g.addEventListener('mouseleave', () => { tip.hidden = true; hits.forEach((h) => h.classList.remove('on')); });
    return el('div', { class: 'chart-wrap' }, g, tip);
  }

  function spark(rates) {
    // Pass rate of each recent run, oldest first, on a fixed 0–100 scale.
    const W = 96, H = 26, P = 4;
    if (!rates.length) return el('span', { class: 'muted', text: '—' });
    const pts = rates.map((v, i) => [rates.length === 1 ? W / 2 : P + (i * (W - 2 * P)) / (rates.length - 1), P + (H - 2 * P) * (1 - v / 100)]);
    const last = pts[pts.length - 1];
    return svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'spark', role: 'img', 'aria-label': `Pass rate of the last ${rates.length} runs: ${rates.map((r) => `${Math.round(r)}%`).join(', ')}` },
      svg('title', {}, document.createTextNode(`Last ${rates.length} run${rates.length > 1 ? 's' : ''}: ${rates.map((r) => `${Math.round(r)}%`).join(' → ')}`)),
      svg('line', { x1: P, x2: W - P, y1: H - P, y2: H - P, class: 'axis' }),
      rates.length > 1 ? svg('polyline', { points: pts.map((p) => p.join(',')).join(' '), class: 'spark-line' }) : null,
      svg('circle', { cx: last[0], cy: last[1], r: 3.5, class: `spark-dot ${rates[rates.length - 1] >= 100 ? 'p' : 'f'}` }));
  }

  function statusBadge(st, text) {
    const icon = { passed: '✓', failed: '✕', running: '●', error: '!', stopped: '■', idle: '–', online: '✓', offline: '✕' }[st] || '–';
    return el('span', { class: `badge ${st}` }, el('span', { class: 'badge-icon', 'aria-hidden': 'true', text: icon }), text);
  }

  function renderOverview() {
    const data = state.overview || { runs: [], tools: {} };
    const range = RANGES.find((r) => r.id === state.range) || RANGES[0];
    const now = Date.now();
    const at = (r) => new Date(r.finishedAt || r.startedAt).getTime();
    const inRange = range.days ? data.runs.filter((r) => now - at(r) <= range.days * DAY) : data.runs;
    const prev = range.days ? data.runs.filter((r) => now - at(r) > range.days * DAY && now - at(r) <= 2 * range.days * DAY) : [];
    const cur = sum(inRange);
    const before = sum(prev);
    const cmp = (a, b) => (range.days && prev.length && a !== null && b !== null ? a - b : null);

    const suites = state.hub.projects.filter((p) => p.kind === 'suite');
    const tools = state.hub.projects.filter((p) => p.kind !== 'suite');
    const runningNow = suites.filter((p) => stateOf(p) === 'running');
    const ready = suites.filter((p) => !p.error).length;
    const online = tools.filter((t) => data.tools[t.id] && data.tools[t.id].online).length;

    // ----- header
    const head = el('div', { class: 'ov-head' },
      el('div', {}, el('h2', { text: 'Overview' }),
        el('p', { class: 'hint' }, `${suites.length} suites · ${tools.length} linked tools · updated ${data.generatedAt ? new Date(data.generatedAt).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) : '—'}`)),
      el('div', { class: 'ov-tools' },
        el('div', { class: 'seg', role: 'radiogroup', 'aria-label': 'Period' }, RANGES.map((r) => el('button', {
          class: 'seg-btn', role: 'radio', 'aria-checked': String(r.id === range.id),
          onclick: () => { state.range = r.id; try { localStorage.setItem('hub.range', r.id); } catch { /* storage off */ } render(); },
        }, r.label))),
        el('button', { class: 'btn', onclick: async (e) => { e.currentTarget.disabled = true; await loadOverview(); render(); } }, 'Refresh')));

    // ----- KPIs
    const kpis = el('section', { class: 'kpis', 'aria-label': 'Key figures' },
      kpi('Pass rate', fmtPct(cur.rate), cur.passed + cur.failed ? `${nf.format(cur.passed)} of ${nf.format(cur.passed + cur.failed)} tests` : 'No tests run', cmp(cur.rate, before.rate), { unit: ' pts' }),
      kpi('Tests executed', nf.format(cur.total), cur.skipped ? `${nf.format(cur.skipped)} skipped` : range.label.toLowerCase(), cmp(cur.total, before.total)),
      kpi('Failed tests', nf.format(cur.failed), `in ${cur.failedRuns} failed run${cur.failedRuns === 1 ? '' : 's'}`, cmp(cur.failed, before.failed), { goodWhenUp: false }),
      kpi('Runs', nf.format(cur.runs), runningNow.length ? `${runningNow.length} running now` : 'none running now', cmp(cur.runs, before.runs)),
      kpi('Avg duration', cur.avgMs === null ? '—' : duration(cur.avgMs), 'per run', null),
      kpi('Environment', `${ready + online}/${suites.length + tools.length}`, 'suites ready, tools online', null));

    // ----- trend
    const legend = el('div', { class: 'legend' },
      el('span', {}, el('i', { class: 'sw p' }), 'Passed'), el('span', {}, el('i', { class: 'sw f' }), 'Failed'), el('span', {}, el('i', { class: 'sw s' }), 'Skipped'));
    const trend = el('section', { class: 'panel' },
      el('div', { class: 'panel-head' },
        el('div', {}, el('h2', { text: 'Execution trend' }), el('p', { class: 'hint', text: `Tests per day across all suites · ${range.label.toLowerCase()}` })),
        el('button', { class: 'link-btn', onclick: () => { state.chartView = state.chartView === 'chart' ? 'table' : 'chart'; render(); } }, state.chartView === 'chart' ? 'View as table' : 'View as chart')),
      state.chartView === 'chart' ? legend : null,
      trendChart(inRange, range.days));

    // ----- health
    const healthRows = [
      ...suites.map((p) => {
        const st = stateOf(p);
        return el('li', {}, el('div', {}, el('b', { text: p.name }), el('span', { class: 'muted', text: p.error ? 'Needs setup' : 'Test suite' })),
          statusBadge(p.error ? 'error' : st === 'running' ? 'running' : 'online', p.error ? 'Setup' : st === 'running' ? 'Running' : 'Ready'));
      }),
      ...tools.map((t) => {
        const pr = data.tools[t.id];
        return el('li', {}, el('div', {}, el('b', { text: t.name }), el('span', { class: 'muted', text: t.url ? t.url.replace(/^https?:\/\//, '') : 'No address' })),
          pr ? statusBadge(pr.online ? 'online' : 'offline', pr.online ? `Online${pr.ms !== undefined ? ` · ${pr.ms} ms` : ''}` : 'Offline') : statusBadge('idle', 'Unknown'));
      }),
    ];
    const health = el('section', { class: 'panel' },
      el('div', { class: 'panel-head' }, el('div', {}, el('h2', { text: 'Environment health' }), el('p', { class: 'hint', text: 'Suite setup and linked tools, checked every 30 s' }))),
      el('ul', { class: 'health' }, healthRows));

    // ----- suites table
    const table = el('section', { class: 'panel' },
      el('div', { class: 'panel-head' }, el('div', {}, el('h2', { text: 'Projects' }), el('p', { class: 'hint', text: 'Latest run of every project, with the pass rate of its last 10 runs' }))),
      el('div', { class: 'table-wrap' }, el('table', { class: 'suites' },
        el('thead', {}, el('tr', {}, ['Project', 'Status', 'Last run', 'Tests', 'Failed', 'Pass rate', 'Trend', 'Duration', ''].map((h, i) => el('th', { class: [3, 4, 5, 7].includes(i) ? 'num' : null, text: h })))),
        el('tbody', {}, state.hub.projects.map((p) => {
          const st = stateOf(p);
          const runs = data.runs.filter((r) => r.projectId === p.id);
          const r = runs[0];
          const isSuite = p.kind === 'suite';
          const pr = data.tools[p.id];
          const badge = isSuite ? statusBadge(st, { running: 'Running', passed: 'Passed', failed: 'Failed', stopped: 'Stopped', idle: 'Not run', error: 'Needs setup' }[st])
            : pr ? statusBadge(pr.online ? 'online' : 'offline', pr.online ? 'Online' : 'Offline') : statusBadge('idle', 'Linked tool');
          return el('tr', { class: 'clickable', onclick: (e) => { if (!e.target.closest('a,button')) location.hash = p.id; } },
            el('td', {}, el('div', { class: 'cell-name' }, el('b', { text: p.name }), el('span', { class: 'muted', text: p.tagline }))),
            el('td', {}, badge),
            el('td', { class: 'muted nowrap', text: r ? ago(r.finishedAt) : isSuite ? 'Never' : '—', title: r ? when(r.finishedAt) : null }),
            el('td', { class: 'num', text: r ? nf.format(r.total) : '—' }),
            el('td', { class: `num${r && r.failed ? ' fail-ink' : ''}`, text: r ? nf.format(r.failed) : '—' }),
            el('td', { class: 'num strong', text: r ? fmtPct(r.passRate) : '—' }),
            el('td', {}, isSuite ? spark(runs.slice(0, 10).reverse().map((x) => x.passRate || 0)) : el('span', { class: 'muted', text: '—' })),
            el('td', { class: 'num muted', text: r ? duration(r.durationMs) : '—' }),
            el('td', { class: 'row-actions' },
              r && r.reportUrl ? el('a', { class: 'btn sm', href: r.reportUrl, target: '_blank', rel: 'noopener' }, 'Report') : null,
              el('button', { class: 'btn sm', onclick: () => { location.hash = p.id; } }, p.error ? 'Set up' : 'Open')));
        })))));

    // ----- activity
    const recent = data.runs.slice().sort((a, b) => at(b) - at(a)).slice(0, 8);
    const activity = el('section', { class: 'panel' },
      el('div', { class: 'panel-head' }, el('div', {}, el('h2', { text: 'Recent activity' }), el('p', { class: 'hint', text: 'Latest runs across all suites' }))),
      recent.length ? el('ol', { class: 'feed' }, recent.map((r) => el('li', {},
        statusBadge(r.status.toLowerCase(), r.status),
        el('div', { class: 'feed-main' },
          el('b', { text: r.projectName }),
          el('span', { class: 'muted', text: [Object.values(r.inputs || {}).join(' / '), (r.scripts || []).length > 2 ? `${r.scripts.length} tests` : (r.scripts || []).join(', ')].filter(Boolean).join(' · ') })),
        el('div', { class: 'feed-meta' },
          el('span', { class: 'strong', text: `${r.passed}/${r.total} passed` }),
          el('span', { class: 'muted', text: `${ago(r.finishedAt)} · ${duration(r.durationMs)}`, title: when(r.finishedAt) })),
        r.reportUrl ? el('a', { class: 'btn sm', href: r.reportUrl, target: '_blank', rel: 'noopener' }, 'Report') : el('span')))) : el('p', { class: 'hint', text: 'No runs yet. Start one from any suite tab.' }));

    // ----- top failures
    const fails = new Map();
    for (const r of inRange) for (const f of r.failures || []) {
      const key = `${r.projectId}::${f.title}`;
      const e = fails.get(key) || { title: f.title, project: r.projectName, file: f.file, error: f.error, count: 0 };
      e.count++;
      fails.set(key, e);
    }
    const topFails = [...fails.values()].sort((a, b) => b.count - a.count).slice(0, 6);
    const failures = el('section', { class: 'panel' },
      el('div', { class: 'panel-head' }, el('div', {}, el('h2', { text: 'Top failures' }), el('p', { class: 'hint', text: `Tests that failed most often · ${range.label.toLowerCase()}` }))),
      topFails.length ? el('ol', { class: 'fail-list' }, topFails.map((f) => el('li', {},
        el('span', { class: 'fail-count', title: `Failed ${f.count} time${f.count > 1 ? 's' : ''}`, text: `${f.count}×` }),
        el('div', { class: 'fail-main' },
          el('b', { text: f.title }),
          el('span', { class: 'muted', text: [f.project, f.file].filter(Boolean).join(' · ') }),
          f.error ? el('code', { text: f.error }) : null)))) : el('p', { class: 'hint', text: 'No failures in this period.' }));

    view.replaceChildren(head, kpis,
      el('div', { class: 'ov-grid wide' }, trend, health),
      table,
      el('div', { class: 'ov-grid' }, activity, failures));
  }

  // ---------- setup / link views ----------
  function renderSetup(p) {
    view.replaceChildren(
      el('div', { class: 'head' }, el('div', {}, el('h2', { text: p.name }), el('p', { text: p.tagline }))),
      el('div', { class: 'notice' }, el('b', { text: 'This project needs setting up before it can run' }), el('span', { text: p.error })));
  }

  function renderLink(p) {
    view.replaceChildren(
      el('div', { class: 'head' },
        el('div', {}, el('h2', { text: p.name }), el('p', { text: p.tagline })),
        p.url ? el('a', { class: 'btn primary', href: p.url, target: '_blank', rel: 'noopener', style: 'flex:none;text-decoration:none' }, 'Open in a new tab') : null),
      p.url ? el('iframe', { class: 'embed', src: p.url, title: p.name }) : el('div', { class: 'notice' }, el('b', { text: 'No address set' }), 'Add a "url" for this tool in hub.config.json.'));
  }

  // ---------- project view ----------
  function renderProject(p) {
    const st = stateOf(p);
    const running = st === 'running';
    const tests = state.tests[p.id] || [];
    const selected = state.selected[p.id];
    const term = (state.search[p.id] || '').toLowerCase();
    const shown = tests.filter((t) => t.toLowerCase().includes(term));

    const inputs = p.inputs.map((i) => el('div', { class: 'field' },
      el('label', { for: `in-${i.id}`, text: i.label }),
      i.options.length
        ? el('select', {
          id: `in-${i.id}`, disabled: running,
          onchange: async (e) => { state.inputs[p.id][i.id] = e.target.value; await loadTests(p); render(); },
        }, i.options.map((o) => el('option', { value: o.value, selected: state.inputs[p.id][i.id] === o.value }, o.label)))
        : el('input', { id: `in-${i.id}`, type: 'text', value: state.inputs[p.id][i.id] || '', disabled: running, onchange: async (e) => { state.inputs[p.id][i.id] = e.target.value; await loadTests(p); render(); } })));

    const list = el('ul', { class: 'tests', 'aria-label': 'Tests' },
      shown.length ? shown.map((t) => el('li', {}, el('label', {},
        el('input', { type: 'checkbox', checked: selected.has(t), disabled: running, onchange: (e) => { e.target.checked ? selected.add(t) : selected.delete(t); updateNote(); } }), t)))
        : el('li', { class: 'empty', text: tests.length ? 'No tests match your search.' : 'No tests found for these options. Check the discovery settings in this repo\u2019s dashboard.config.json.' }));

    const note = el('p', { class: 'selection-note' });
    function updateNote() {
      note.textContent = selected.size ? `${selected.size} of ${tests.length} tests selected.` : `Nothing selected, so Run starts all ${tests.length} tests.`;
    }
    updateNote();

    const controls = el('section', { class: 'panel' },
      el('h2', { text: 'Run settings' }),
      el('p', { class: 'hint', text: 'Choose options and tests, then run.', style: 'margin-bottom:14px' }),
      inputs,
      el('div', { class: 'tests-head' },
        el('b', { text: `Tests (${tests.length})` }),
        el('span', {},
          el('button', { class: 'link-btn', disabled: running, onclick: () => { shown.forEach((t) => selected.add(t)); render(); } }, 'Select all'),
          ' \u00a0 ',
          el('button', { class: 'link-btn', disabled: running, onclick: () => { selected.clear(); render(); } }, 'Clear'))),
      el('input', { class: 'search', type: 'search', placeholder: 'Search tests', value: state.search[p.id] || '', 'aria-label': 'Search tests',
        oninput: (e) => { state.search[p.id] = e.target.value; render(); const s = view.querySelector('.search'); s.focus(); s.setSelectionRange(s.value.length, s.value.length); } }),
      list, note,
      el('div', { class: 'actions' },
        el('button', { class: 'btn primary', disabled: running || !tests.length, onclick: () => startRun(p) }, running ? 'Running…' : 'Run tests'),
        el('button', { class: 'btn danger', disabled: !running, onclick: () => stopRun(p) }, 'Stop')));

    const s = state.status[p.id] || { log: [] };
    const live = running ? s.live || { passed: 0, failed: 0, skipped: 0 } : null;
    const runPanel = el('section', { class: 'panel' },
      el('h2', { text: running ? 'Live run' : 'Console' }),
      el('p', { class: 'hint', text: running ? `Started ${when(s.run && s.run.startedAt)}: ${(s.run && s.run.scripts || []).join(', ')}` : 'Output from the most recent run appears here.' }),
      running ? el('div', { class: 'counters', id: 'live-counters' },
        el('div', { class: 'counter p' }, el('b', { id: 'live-p', text: live.passed }), el('span', { text: 'Passed so far' })),
        el('div', { class: 'counter f' }, el('b', { id: 'live-f', text: live.failed }), el('span', { text: 'Failed so far' })),
        el('div', { class: 'counter' }, el('b', { id: 'live-s', text: live.skipped }), el('span', { text: 'Skipped' }))) : null,
      running ? el('div', { id: 'live-rail' }, rail(live.passed, live.failed, live.skipped, true)) : null,
      el('div', { class: 'console', id: 'console', role: 'log', 'aria-live': 'off' }, (s.log || []).map(lineNode)));

    const hist = state.history[p.id] || [];
    view.replaceChildren(
      el('div', { class: 'head' },
        el('div', {}, el('h2', { text: p.name }), el('p', { text: p.tagline })),
        el('span', { class: 'chip' }, el('span', { class: `dot ${st}`, 'aria-hidden': 'true' }), stateLabel[st])),
      el('div', { class: 'layout' }, controls, runPanel),
      latestPanel(hist[0]),
      historyPanel(hist));

    const c = document.getElementById('console');
    c.scrollTop = c.scrollHeight;
  }

  function lineNode({ stream, line }) {
    const cls = stream === 'err' ? 'err' : stream === 'meta' ? 'meta' : /^\s*(✓|ok)\s+\d+/.test(line) ? 'pass' : null;
    return el('div', { class: cls, text: line });
  }

  function latestPanel(r) {
    if (!r) return el('section', { class: 'panel' }, el('h2', { text: 'Latest result' }), el('p', { class: 'hint', text: 'No runs yet. Your first result will show here.' }));
    return el('section', { class: 'panel' },
      el('h2', { text: 'Latest result' }),
      el('p', { class: 'hint' }, el('span', { class: `status ${r.status}`, text: r.status }), ` \u2014 ${when(r.finishedAt)}`),
      el('div', { class: 'counters' },
        el('div', { class: 'counter' }, el('b', { text: nf.format(r.total) }), el('span', { text: 'Tests' })),
        el('div', { class: 'counter p' }, el('b', { text: nf.format(r.passed) }), el('span', { text: r.flaky ? `Passed (${r.flaky} flaky)` : 'Passed' })),
        el('div', { class: 'counter f' }, el('b', { text: nf.format(r.failed) }), el('span', { text: 'Failed' })),
        el('div', { class: 'counter' }, el('b', { text: `${r.passRate}%` }), el('span', { text: 'Pass rate' })),
        el('div', { class: 'counter' }, el('b', { text: duration(r.durationMs) }), el('span', { text: 'Duration' }))),
      rail(r.passed, r.failed, r.skipped, true),
      el('div', { class: 'result-meta' },
        el('span', { text: `Options: ${Object.entries(r.inputs || {}).map(([k, v]) => `${k} ${v}`).join(', ') || 'default'}` }),
        el('span', { text: `Tests: ${(r.scripts || []).join(', ')}` })),
      el('div', { class: 'reports' },
        r.reportUrl ? el('a', { class: 'btn', href: r.reportUrl, target: '_blank', rel: 'noopener' }, 'Open HTML report') : null,
        r.allureUrl ? el('a', { class: 'btn', href: r.allureUrl, target: '_blank', rel: 'noopener' }, 'Open Allure report') : null),
      r.failures && r.failures.length ? el('ul', { class: 'failures', 'aria-label': 'Failures' },
        r.failures.slice(0, 8).map((f) => el('li', {}, el('b', { text: f.title }), el('div', { class: 'hint', text: [f.file, f.browser].filter(Boolean).join(' \u2022 ') }), f.error ? el('pre', { text: f.error }) : null))) : null);
  }

  function historyPanel(runs) {
    return el('section', { class: 'panel' },
      el('h2', { text: 'Run history' }),
      runs.length ? el('div', { class: 'table-wrap' }, el('table', {},
        el('thead', {}, el('tr', {}, ['When', 'Options', 'Tests', 'Passed', 'Failed', 'Pass rate', 'Duration', 'Status', 'Report'].map((h, i) => el('th', { class: i >= 3 && i <= 6 ? 'num' : null, text: h })))),
        el('tbody', {}, runs.map((r) => el('tr', {},
          el('td', { text: when(r.finishedAt) }),
          el('td', { text: Object.values(r.inputs || {}).join(' / ') || '—' }),
          el('td', { text: (r.scripts || []).length > 2 ? `${r.scripts.length} selected` : (r.scripts || []).join(', ') }),
          el('td', { class: 'num', text: nf.format(r.passed) }),
          el('td', { class: 'num', text: nf.format(r.failed) }),
          el('td', { class: 'num', text: `${r.passRate}%` }),
          el('td', { class: 'num', text: duration(r.durationMs) }),
          el('td', {}, el('span', { class: `status ${r.status}`, text: r.status })),
          el('td', {}, r.reportUrl ? el('a', { href: r.reportUrl, target: '_blank', rel: 'noopener' }, 'Open') : '—')))))) : el('p', { class: 'hint', text: 'Runs you start will be listed here.' }));
  }

  // ---------- actions ----------
  async function startRun(p) {
    try {
      const run = await api(`/api/projects/${p.id}/run`, { inputs: state.inputs[p.id], scripts: [...state.selected[p.id]] });
      state.status[p.id] = { running: true, run, live: { passed: 0, failed: 0, skipped: 0 }, log: state.status[p.id].log || [] };
      renderTabs();
      render();
    } catch (e) {
      toast(e.message);
    }
  }
  async function stopRun(p) {
    try { await api(`/api/projects/${p.id}/stop`, {}); } catch (e) { toast(e.message); }
  }

  // ---------- live updates ----------
  socket.on('run:start', (meta) => {
    state.status[meta.projectId] = { running: true, run: meta, live: { passed: 0, failed: 0, skipped: 0 }, log: [] };
    renderTabs();
    if (state.active === meta.projectId) render();
  });

  socket.on('run:log', ({ projectId, stream, line }) => {
    const s = (state.status[projectId] ||= { running: false, log: [] });
    s.log.push({ stream, line });
    if (s.log.length > 3000) s.log.splice(0, s.log.length - 3000);
    if (state.active !== projectId) return;
    const c = document.getElementById('console');
    if (!c) return;
    const atBottom = c.scrollHeight - c.scrollTop - c.clientHeight < 40;
    c.append(lineNode({ stream, line }));
    if (atBottom) c.scrollTop = c.scrollHeight;
  });

  socket.on('run:progress', ({ projectId, live }) => {
    const s = state.status[projectId];
    if (s) s.live = live;
    if (state.active !== projectId) return;
    const set = (id, v) => { const n = document.getElementById(id); if (n) n.textContent = v; };
    set('live-p', live.passed); set('live-f', live.failed); set('live-s', live.skipped);
    const holder = document.getElementById('live-rail');
    if (holder) holder.replaceChildren(rail(live.passed, live.failed, live.skipped, true));
  });

  socket.on('run:end', async (run) => {
    const s = state.status[run.projectId];
    if (s) { s.running = false; s.live = null; }
    const p = project(run.projectId);
    if (p) p.lastRun = run;
    toast(`${run.projectName}: ${run.status.toLowerCase()} \u2014 ${run.passed} passed, ${run.failed} failed`);
    if (state.active === run.projectId && p) await loadHistory(p);
    if (state.active === 'overview') await loadOverview();
    renderTabs();
    if (state.active === run.projectId || state.active === 'overview') render();
  });

  socket.on('run:update', async ({ projectId }) => {
    const p = project(projectId);
    if (p && state.active === projectId) { await loadHistory(p); render(); }
  });

  // ---------- restart & connection ----------
  const offline = document.getElementById('offline');
  const restartBtn = document.getElementById('restart-hub');
  let restarting = false;
  let offlineTimer = null;
  let restartTimer = null;

  function showBanner(title, ...body) {
    offline.replaceChildren(el('b', { text: title }), el('span', {}, ...body));
    offline.hidden = false;
  }
  const stillDown = () => showBanner('The dashboard server isn’t responding',
    'It restarts itself automatically when started with ', el('code', { text: 'npm start' }),
    '. If it doesn’t come back within a minute, run that command in the web-execution-hub folder.');

  restartBtn.addEventListener('click', async () => {
    const running = state.hub ? state.hub.projects.filter((p) => state.status[p.id] && state.status[p.id].running).map((p) => p.name) : [];
    const question = running.length
      ? `Restart the dashboard?\n\nThis stops the run in progress for: ${running.join(', ')}.`
      : 'Restart the dashboard server?';
    if (!confirm(question)) return;
    restarting = true;
    restartBtn.disabled = true;
    restartBtn.textContent = 'Restarting…';
    showBanner('Restarting the dashboard…', 'This page reloads when it’s back, usually within a few seconds.');
    try {
      const res = await fetch('/api/restart', { method: 'POST', headers: { 'X-Hub-Action': 'restart' } });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `Request failed (${res.status})`);
    } catch (e) {
      // The server is already down or frozen: wait for the supervisor to bring it back.
      if (e instanceof TypeError) showBanner('Waiting for the dashboard server…', 'It isn’t responding. This page reloads as soon as it’s back.');
      else { restarting = false; restartBtn.disabled = false; restartBtn.textContent = 'Restart dashboard'; offline.hidden = true; return toast(e.message); }
    }
    clearTimeout(restartTimer);
    restartTimer = setTimeout(() => { if (restarting) { stillDown(); restartBtn.disabled = false; restartBtn.textContent = 'Restart dashboard'; } }, 30000);
  });

  socket.on('disconnect', () => {
    if (restarting) return;
    clearTimeout(offlineTimer);
    offlineTimer = setTimeout(() => { if (!socket.connected) stillDown(); }, 3000);
  });

  socket.on('connect', async () => {
    clearTimeout(offlineTimer);
    if (restarting) return location.reload();
    offline.hidden = true;
    // Reconnects after the server restarts: refresh everything.
    if (!state.hub) return;
    await loadHub();
    await route();
  });

  window.addEventListener('hashchange', route);
  setInterval(async () => {
    if (state.active !== 'overview' || !socket.connected || document.hidden) return;
    await loadOverview();
    if (state.active === 'overview') render();
  }, 30000);
  setInterval(async () => {
    // A frozen server can keep its socket open, so also check that it still answers.
    if (restarting || !socket.connected) return;
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 8000);
    try { await fetch('/api/hub', { signal: ctrl.signal, cache: 'no-store' }); offline.hidden = true; } catch { stillDown(); } finally { clearTimeout(t); }
  }, 20000);

  loadHub().then(route).catch((e) => {
    view.replaceChildren(el('div', { class: 'notice' }, el('b', { text: 'The hub could not load' }), e.message));
  });
})();
