(() => {
  'use strict';

  const state = { data: null, error: null, loading: false, selectedRun: {}, showAllFailures: false };
  const view = document.getElementById('view');
  const tabs = document.getElementById('tabs');
  const tip = document.getElementById('tip');
  const charts = []; // [container, draw] pairs, redrawn on resize

  // ---------- helpers ----------
  function el(tag, attrs, ...kids) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') node.className = v;
      else if (k === 'text') node.textContent = v;
      else if (k === 'style') node.setAttribute('style', v);
      else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) node.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    return node;
  }
  function svg(tag, attrs, ...kids) {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [k, v] of Object.entries(attrs || {})) if (v != null) node.setAttribute(k, v);
    for (const kid of kids.flat()) if (kid) node.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    return node;
  }
  const nf = new Intl.NumberFormat();
  const fmtRate = (v) => (v == null ? '—' : Number.isInteger(v) ? String(v) : v.toFixed(1));
  const t = (iso) => { const x = new Date(iso).getTime(); return Number.isFinite(x) ? x : null; };
  function ago(iso) {
    const ms = t(iso);
    if (ms == null) return '—';
    const s = Math.max(0, (Date.now() - ms) / 1000);
    if (s < 45) return 'just now';
    if (s < 3600) return `${Math.round(s / 60)} min ago`;
    if (s < 86400) return `${Math.round(s / 3600)} h ago`;
    const d = Math.round(s / 86400);
    return d === 1 ? 'yesterday' : `${d} days ago`;
  }
  const dateFmt = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const dayFmt = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' });
  const when = (iso) => (t(iso) == null ? '—' : dateFmt.format(new Date(iso)));
  function dur(ms) {
    if (ms == null) return '—';
    const s = Math.round(ms / 1000);
    if (s < 60) return `${s}s`;
    const m = Math.floor(s / 60);
    if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`;
    return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
  }
  const plural = (n, word) => `${nf.format(n)} ${word}${n === 1 ? '' : 's'}`;

  const HEALTH = {
    healthy: { label: 'Healthy', icon: '✓' },
    'at-risk': { label: 'At risk', icon: '!' },
    failing: { label: 'Failing', icon: '✕' },
    'no-data': { label: 'No runs yet', icon: '–' },
    disconnected: { label: 'Not connected', icon: '!' },
  };
  const RUN = {
    passed: { label: 'Passed', icon: '✓' },
    failed: { label: 'Failed', icon: '✕' },
    stopped: { label: 'Stopped', icon: '■' },
    empty: { label: 'No tests', icon: '–' },
  };
  function pill(kind, map) {
    const def = (map || HEALTH)[kind] || { label: kind, icon: '•' };
    return el('span', { class: `pill ${kind}` }, el('span', { class: 'pill-icon', 'aria-hidden': 'true', text: def.icon }), def.label);
  }
  const runningPill = () => el('span', { class: 'pill running' }, el('span', { class: 'dot running', 'aria-hidden': 'true' }), 'Running');

  // ---------- tooltip ----------
  function showTip(evt, title, rows) {
    tip.replaceChildren(el('b', { text: title }), ...rows.map(([k, v]) => el('div', { class: 'tip-row' }, el('span', { text: k }), el('em', { text: v }))));
    tip.hidden = false;
    const pad = 14;
    const { innerWidth: W, innerHeight: H } = window;
    const r = tip.getBoundingClientRect();
    let x = evt.clientX + pad;
    let y = evt.clientY + pad;
    if (x + r.width > W - 8) x = evt.clientX - r.width - pad;
    if (y + r.height > H - 8) y = evt.clientY - r.height - pad;
    tip.style.left = `${Math.max(8, x)}px`;
    tip.style.top = `${Math.max(8, y)}px`;
  }
  const hideTip = () => { tip.hidden = true; };

  // ---------- marks ----------
  /** Pass / fail / skipped as one segmented bar (status colors; identity is in the legend and tooltip). */
  function segBar(c, opts = {}) {
    const passed = (c.passed || 0) + (c.flaky || 0);
    const failed = c.failed || 0;
    const skipped = c.skipped || 0;
    const total = passed + failed + skipped;
    const bar = el('div', { class: `bar${opts.lg ? ' lg' : ''}`, role: 'img', 'aria-label': `${passed} passed, ${failed} failed, ${skipped} ${opts.skippedLabel || 'skipped'}` });
    if (!total) return bar.appendChild(el('span', { class: 'none' })) && bar;
    const parts = [['passed', passed, 'Passed'], ['failed', failed, 'Failed'], ['skipped', skipped, opts.skippedLabel || 'Skipped']];
    for (const [cls, n, label] of parts) {
      if (!n) continue;
      const seg = el('span', { class: cls, style: `flex:${n} 1 0` });
      seg.addEventListener('mousemove', (e) => showTip(e, opts.title || label, [[label, `${nf.format(n)} of ${nf.format(total)}`], ['Share', `${fmtRate(Math.round((n / total) * 1000) / 10)}%`]]));
      seg.addEventListener('mouseleave', hideTip);
      bar.append(seg);
    }
    return bar;
  }

  /**
   * Line chart of pass rate (0–100). points: [{label, value|null, rows:[[k,v]], fail?}]
   * mini: sparkline without axes. Gaps (null) break the line rather than interpolate.
   */
  function lineChart(points, { mini = false, height = 220, target = null, ariaLabel = 'Pass rate trend' } = {}) {
    const box = el('div', { class: 'chart', role: 'img', 'aria-label': ariaLabel });
    const draw = () => {
      const W = Math.max(mini ? 80 : 240, box.clientWidth || (mini ? 120 : 600));
      const H = mini ? 40 : height;
      const m = mini ? { l: 4, r: 6, t: 6, b: 6 } : { l: 38, r: 46, t: 12, b: 26 };
      const iw = W - m.l - m.r;
      const ih = H - m.t - m.b;
      const n = points.length;
      const xs = (i) => m.l + (n <= 1 ? iw / 2 : (i / (n - 1)) * iw);
      const vals = points.map((p) => p.value).filter((v) => v != null);
      let lo = 0;
      if (mini && vals.length) lo = Math.max(0, Math.min(...vals) - 10);
      const ys = (v) => m.t + ih - ((v - lo) / (100 - lo || 1)) * ih;
      const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, height: H, preserveAspectRatio: 'none' });

      if (!mini) {
        const grid = svg('g', { class: 'grid' });
        const axis = svg('g', { class: 'axis' });
        for (const v of [0, 25, 50, 75, 100]) {
          grid.append(svg('line', { x1: m.l, x2: W - m.r, y1: ys(v), y2: ys(v) }));
          axis.append(svg('text', { x: m.l - 8, y: ys(v) + 4, 'text-anchor': 'end' }, `${v}%`));
        }
        const step = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(iw / 90))));
        let prevLabel = null;
        points.forEach((p, i) => {
          if (i % step && i !== n - 1) return;
          if (i !== n - 1 && n - 1 - i < step) return; // keep the last label clear of its neighbour
          if (p.label === prevLabel && i !== n - 1) return; // several runs on one day: label the day once
          prevLabel = p.label;
          axis.append(svg('text', { x: xs(i), y: H - 6, 'text-anchor': n === 1 ? 'middle' : i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle' }, p.label));
        });
        root.append(grid, axis);
        if (target != null) {
          root.append(svg('line', { class: 'target', x1: m.l, x2: W - m.r, y1: ys(target), y2: ys(target) }));
          root.append(svg('text', { class: 'target-label', x: m.l + 6, y: ys(target) - 6 }, `Target ${target}%`));
        }
      }

      // Line segments, broken at gaps.
      let d = '';
      let area = '';
      let segStart = null;
      points.forEach((p, i) => {
        if (p.value == null) {
          if (segStart != null && !mini) area += `L${xs(i - 1)},${ys(lo)}L${xs(segStart)},${ys(lo)}Z`;
          segStart = null;
          return;
        }
        const cmd = segStart == null ? 'M' : 'L';
        if (segStart == null) segStart = i;
        d += `${cmd}${xs(i)},${ys(p.value)}`;
        area += `${cmd}${xs(i)},${ys(p.value)}`;
      });
      if (segStart != null && !mini) area += `L${xs(n - 1)},${ys(lo)}L${xs(segStart)},${ys(lo)}Z`;
      if (!mini && area) root.append(svg('path', { class: 'area', d: area }));
      if (d) root.append(svg('path', { class: 'line', d }));

      // Isolated points (no neighbour) need a marker or they are invisible.
      points.forEach((p, i) => {
        if (p.value == null) return;
        const isolated = (i === 0 || points[i - 1].value == null) && (i === n - 1 || points[i + 1].value == null);
        if (isolated && !(i === lastIndex())) root.append(svg('circle', { class: `pt${p.fail ? ' fail' : ''}`, cx: xs(i), cy: ys(p.value), r: mini ? 3 : 4 }));
      });
      function lastIndex() { for (let i = n - 1; i >= 0; i -= 1) if (points[i].value != null) return i; return -1; }
      const li = lastIndex();
      if (li >= 0) {
        root.append(svg('circle', { class: `pt${points[li].fail ? ' fail' : ''}`, cx: xs(li), cy: ys(points[li].value), r: mini ? 3.5 : 5 }));
        if (!mini) root.append(svg('text', { class: 'end-label', x: xs(li) + 9, y: ys(points[li].value) + 4 }, `${fmtRate(points[li].value)}%`));
      }

      // Hover: crosshair + highlighted point + tooltip on the nearest x.
      const cross = svg('line', { class: 'cross', y1: m.t, y2: H - m.b, visibility: 'hidden' });
      const hi = svg('circle', { class: 'pt', r: mini ? 3.5 : 5, visibility: 'hidden' });
      const hit = svg('rect', { x: 0, y: 0, width: W, height: H, fill: 'transparent' });
      hit.addEventListener('mousemove', (e) => {
        const rect = root.getBoundingClientRect();
        const px = ((e.clientX - rect.left) / rect.width) * W;
        const i = n <= 1 ? 0 : Math.max(0, Math.min(n - 1, Math.round(((px - m.l) / iw) * (n - 1))));
        const p = points[i];
        cross.setAttribute('x1', xs(i));
        cross.setAttribute('x2', xs(i));
        cross.setAttribute('visibility', mini ? 'hidden' : 'visible');
        if (p.value != null) {
          hi.setAttribute('cx', xs(i));
          hi.setAttribute('cy', ys(p.value));
          hi.setAttribute('class', `pt${p.fail ? ' fail' : ''}`);
          hi.setAttribute('visibility', 'visible');
        } else hi.setAttribute('visibility', 'hidden');
        showTip(e, p.title || p.label, p.value == null ? [['Pass rate', 'No runs']] : p.rows || [['Pass rate', `${fmtRate(p.value)}%`]]);
      });
      hit.addEventListener('mouseleave', () => { cross.setAttribute('visibility', 'hidden'); hi.setAttribute('visibility', 'hidden'); hideTip(); });
      root.append(cross, hi, hit);
      box.replaceChildren(root);
    };
    charts.push([box, draw]);
    return box;
  }

  function delta(v, suffix = ' pts') {
    if (v == null) return null;
    if (Math.abs(v) < 0.05) return el('span', { class: 'delta flat', title: 'Change against the previous run' }, '• no change');
    return el('span', { class: `delta ${v > 0 ? 'up' : 'down'}`, title: 'Change against the previous run' }, `${v > 0 ? '▲' : '▼'} ${fmtRate(Math.abs(v))}${suffix}`);
  }

  function runPoints(runs) {
    return runs.slice().reverse().map((r) => ({
      label: dayFmt.format(new Date(r.startedAt)),
      title: when(r.startedAt),
      value: r.passRate,
      fail: r.failed > 0,
      rows: [
        ['Pass rate', r.passRate == null ? '—' : `${fmtRate(r.passRate)}%`],
        ['Passed', nf.format(r.passed + r.flaky)],
        ['Failed', nf.format(r.failed)],
        ...(r.labels.length ? [['Scope', r.labels.join(' · ')]] : []),
      ],
    }));
  }

  // ---------- frame ----------
  function renderChrome() {
    const d = state.data;
    if (!d) return;
    const b = d.branding || {};
    document.getElementById('brand-title').textContent = b.title || 'Quality Command Center';
    document.getElementById('brand-sub').textContent = [b.organisation, b.subtitle].filter(Boolean).join(' · ');
    document.title = b.title || 'Quality Command Center';
    const route = currentRoute();
    // "Run tests" opens the execution console inside this dashboard: the current module's, or the
    // first module whose console is up.
    const link = document.getElementById('console-link');
    const target = (route.name === 'module' && d.modules.find((m) => m.id === route.id && m.console))
      || d.modules.find((m) => m.console && m.console.reachable) || d.modules.find((m) => m.console);
    link.hidden = !target;
    if (target) link.href = `#/module/${encodeURIComponent(target.id)}/run`;
    link.setAttribute('aria-current', route.view === 'run' ? 'page' : 'false');

    const tab = (href, label, active, dotClass) => el('a', { class: 'tab', href, 'aria-current': active ? 'page' : null }, dotClass ? el('span', { class: `dot ${dotClass}`, 'aria-hidden': 'true' }) : null, label);
    tabs.replaceChildren(
      tab('#/', 'Overview', route.name === 'overview'),
      ...d.modules.map((m) => tab(`#/module/${encodeURIComponent(m.id)}`, m.name, route.id === m.id, m.running ? 'running' : m.health))
    );
    updateStamp();
  }

  function updateStamp() {
    const s = document.getElementById('updated');
    if (state.error) s.textContent = 'Update failed — retrying';
    else if (state.data) s.textContent = `Updated ${ago(state.data.generatedAt)}`;
  }

  function currentRoute() {
    const m = /^#\/module\/([^/]+)(\/run)?$/.exec(location.hash);
    return m ? { name: 'module', id: decodeURIComponent(m[1]), view: m[2] ? 'run' : 'results' } : { name: 'overview', view: 'overview' };
  }

  function render() {
    charts.length = 0;
    hideTip();
    renderChrome();
    if (!state.data) {
      syncConsole(currentRoute(), null);
      view.replaceChildren(state.error
        ? el('div', { class: 'notice' }, el('div', {}, el('b', { text: 'Results could not be loaded' }), el('span', { text: state.error })))
        : el('div', { class: 'loading', role: 'status' }, el('span', { class: 'spinner', 'aria-hidden': 'true' }), 'Loading results…'));
      return;
    }
    const route = currentRoute();
    const mod = route.name === 'module' && state.data.modules.find((m) => m.id === route.id);
    if (route.name === 'module' && !mod) {
      view.replaceChildren(el('div', { class: 'notice' }, el('div', {}, el('b', { text: 'Module not found' }), el('span', {}, 'It may have been removed from the configuration. ', el('a', { href: '#/' }, 'Back to overview')))));
    } else view.replaceChildren(mod ? renderModule(mod, route) : renderOverview(state.data));
    syncConsole(route, mod || null);
    drawCharts();
  }

  // ---------- embedded execution consoles ----------
  // One iframe per module, created on first visit and then kept alive (only hidden) so a run in
  // progress keeps streaming while you look at results or other modules, and the 30 s data
  // refresh never reloads it.
  const consoleHost = document.getElementById('consoles');
  const frames = new Map();
  function syncConsole(route, mod) {
    const runView = route.name === 'module' && route.view === 'run';
    document.body.classList.toggle('run-mode', runView);
    const want = runView && mod && mod.console && mod.console.reachable ? mod : null;
    for (const [id, frame] of frames) frame.hidden = !want || id !== want.id;
    if (!want) { consoleHost.hidden = true; return; }
    let frame = frames.get(want.id);
    if (!frame || frame.dataset.src !== want.console.embedUrl) {
      if (frame) frame.remove();
      frame = el('iframe', { class: 'console-frame', src: want.console.embedUrl, 'data-src': want.console.embedUrl, title: `${want.name} execution console`, allow: 'clipboard-read; clipboard-write; fullscreen' });
      frames.set(want.id, frame);
      consoleHost.append(frame);
    }
    frame.hidden = false;
    consoleHost.hidden = false;
    sizeConsole();
  }
  function reloadConsole(id) {
    const frame = frames.get(id);
    if (frame) frame.src = frame.dataset.src;
  }
  function sizeConsole() {
    const bar = document.querySelector('.topbar');
    document.documentElement.style.setProperty('--topbar-h', `${bar ? bar.offsetHeight : 106}px`);
  }

  function drawCharts() { for (const [, draw] of charts) draw(); }

  // ---------- overview ----------
  function renderOverview(d) {
    const o = d.overall;
    return el('div', { class: 'stack' },
      hero(o, d),
      kpis(o, d),
      el('div', { class: 'section-head' }, el('h2', { text: 'Module health' }), el('span', { class: 'sub', text: 'Latest run of each module' })),
      el('div', { class: 'modules' }, d.modules.map(moduleCard)),
      el('div', { class: 'grid-2' }, trendPanel(d), activityPanel(d)),
      failuresPanel(d),
      summaryPanel(d));
  }

  function hero(o, d) {
    const v = o.verdict;
    const icon = { ready: '✓', 'at-risk': '!', 'not-ready': '✕', 'no-data': '–' }[v.level];
    const executed = o.passed + o.flaky + o.failed;
    return el('section', { class: `panel hero v-${v.level}` },
      el('div', { class: 'hero-verdict' },
        el('div', { class: 'hero-kicker', text: 'Release readiness' }),
        el('div', { class: 'hero-headline' }, el('span', { class: 'verdict-badge', 'aria-hidden': 'true', text: icon }), v.headline),
        el('ul', { class: 'reasons' }, v.reasons.map((r) => el('li', { text: r })))),
      el('div', { class: 'hero-score' },
        el('div', { class: 'hero-kicker', text: 'Overall pass rate' }),
        el('div', { class: 'hero-number num' }, fmtRate(o.passRate), o.passRate == null ? null : el('small', { text: '%' })),
        segBar(o, { lg: true, title: 'Latest runs, all modules' }),
        el('div', { class: 'hero-caption' }, executed
          ? `${nf.format(o.passed + o.flaky)} of ${plural(executed, 'executed test')} passed, across the latest run of ${plural(o.reporting, 'module')}.`
          : 'No executed tests yet.')));
  }

  function kpis(o) {
    const tile = (label, value, foot, dotClass, small) => el('div', { class: 'kpi' },
      el('div', { class: 'kpi-label' }, dotClass ? el('span', { class: `dot ${dotClass}`, 'aria-hidden': 'true' }) : null, label),
      el('div', { class: `kpi-value num${small ? ' sm' : ''}`, text: value }),
      el('div', { class: 'kpi-foot', text: foot }));
    const last = o.lastExecution;
    return el('section', { class: 'kpis', 'aria-label': 'Key figures' },
      tile('Tests executed', nf.format(o.total), `${nf.format(o.skipped)} skipped or pending`),
      tile('Passed', nf.format(o.passed + o.flaky), o.flaky ? `${nf.format(o.flaky)} passed on retry` : 'First-attempt passes', 'passed'),
      tile('Failed', nf.format(o.failed), o.failed ? 'Needs attention' : 'No failures in latest runs', 'failed'),
      tile('Healthy modules', `${o.healthy} / ${o.modules}`, o.running.length ? `Running now: ${o.running.join(', ')}` : `${o.reporting} reporting results`, o.running.length ? 'running' : 'healthy'),
      tile('Last execution', last ? ago(last.startedAt) : '—', last ? `${last.moduleName} · ${when(last.startedAt)}` : 'Nothing has run yet', null, true));
  }

  function moduleCard(m) {
    const r = m.lastRun;
    const href = `#/module/${encodeURIComponent(m.id)}`;
    const status = el('div', { style: 'display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end' }, m.running ? runningPill() : null, pill(m.health));
    const head = el('div', { class: 'card-head' }, el('div', { class: 'card-title' }, el('b', { text: m.name }), el('span', { text: m.category })), status);

    if (!r) {
      const msg = m.connection.problems[0] || 'No results have been recorded for this module yet. Results appear here after its first run.';
      return el('a', { class: 'card', href }, head,
        el('div', { class: 'card-rate none', text: m.health === 'disconnected' ? 'Not connected' : 'Awaiting first run' }),
        el('div', { class: 'card-note', text: msg }),
        el('div', { class: 'card-foot' }, el('span', { text: 'View module' }), el('span', { 'aria-hidden': 'true', text: '→' })));
    }
    const points = runPoints(m.runs.slice(0, 12));
    const spark = points.length > 1 ? lineChart(points, { mini: true, ariaLabel: `${m.name} pass rate over the last ${points.length} runs` }) : null;
    if (spark) spark.classList.add('spark');
    return el('a', { class: 'card', href }, head,
      el('div', { class: 'card-score' },
        el('div', {},
          el('div', { class: 'card-rate num' }, fmtRate(r.passRate), r.passRate == null ? null : el('small', { text: '%' })),
          el('div', { class: 'card-meta' }, delta(m.delta) || 'pass rate, latest run')),
        spark),
      segBar(r, { skippedLabel: r.skippedLabel, title: `${m.name} · latest run` }),
      el('div', { class: 'counts' },
        el('span', {}, el('span', { class: 'dot passed', 'aria-hidden': 'true' }), `${nf.format(r.passed + r.flaky)} passed`),
        el('span', {}, el('span', { class: 'dot failed', 'aria-hidden': 'true' }), `${nf.format(r.failed)} failed`),
        r.skipped ? el('span', {}, el('span', { class: 'dot skipped', 'aria-hidden': 'true' }), `${nf.format(r.skipped)} ${r.skippedLabel.toLowerCase()}`) : null),
      el('div', { class: 'card-foot' },
        el('span', { title: when(r.startedAt) }, `Last run ${ago(r.startedAt)}`),
        el('span', { class: 'labels' }, m.stale ? el('span', { class: 'pill stale' }, el('span', { class: 'pill-icon', text: '!' }), 'Stale') : null, r.labels.slice(0, 3).map((l) => el('span', { class: 'tag', text: l })))));
  }

  function trendPanel(d) {
    const points = d.trend.map((x) => ({
      label: dayFmt.format(new Date(x.date)),
      value: x.passRate,
      fail: x.failed > 0,
      rows: x.runs
        ? [['Pass rate', `${fmtRate(x.passRate)}%`], ['Tests executed', nf.format(x.executed)], ['Failed', nf.format(x.failed)], ['Runs', nf.format(x.runs)], ['Modules', x.modules.join(', ')]]
        : [['Pass rate', 'No runs']],
    }));
    const any = d.trend.some((x) => x.runs);
    return el('section', { class: 'panel' },
      el('div', { class: 'panel-head' }, el('div', {}, el('h2', { text: 'Pass-rate trend' }), el('p', { text: 'All runs of all modules, per day, last 14 days' }))),
      any ? lineChart(points, { target: d.thresholds.healthy, height: 230, ariaLabel: 'Daily pass rate, last 14 days' }) : el('div', { class: 'empty', text: 'No runs in the last 14 days.' }),
      any ? el('div', { class: 'legend' }, el('span', {}, el('span', { class: 'swatch-line' }), 'Daily pass rate'), el('span', {}, el('span', { class: 'swatch-target' }), `Healthy target (${d.thresholds.healthy}%)`)) : null);
  }

  function activityPanel(d) {
    return el('section', { class: 'panel' },
      el('div', { class: 'panel-head' }, el('div', {}, el('h2', { text: 'Recent executions' }), el('p', { text: 'Newest first, all modules' }))),
      d.activity.length
        ? el('div', { class: 'feed' }, d.activity.slice(0, 8).map((a) => el('a', { class: 'feed-item', href: `#/module/${encodeURIComponent(a.moduleId)}` },
            el('span', { class: `dot ${a.status === 'passed' || a.status === 'failed' ? a.status : 'skipped'}`, 'aria-hidden': 'true' }),
            el('div', { style: 'min-width:0' },
              el('div', { class: 'feed-title', text: a.moduleName }),
              el('div', { class: 'feed-sub', text: [ago(a.startedAt), ...a.labels.slice(0, 2)].join(' · ') })),
            el('div', { class: 'feed-rate num' }, a.passRate == null ? '—' : `${fmtRate(a.passRate)}%`, el('span', { text: `${nf.format(a.passed)}/${nf.format(a.passed + a.failed)} passed` })))))
        : el('div', { class: 'empty', text: 'Nothing has run yet.' }));
  }

  function failureItem(f, showModule) {
    return el('div', { class: 'failure' },
      el('div', { class: 'failure-head' },
        el('div', { class: 'failure-title', text: f.title }),
        showModule ? el('a', { class: 'tag', href: `#/module/${encodeURIComponent(f.moduleId)}`, style: 'text-decoration:none', text: f.moduleName }) : f.tag ? el('span', { class: 'tag', text: f.tag }) : null),
      f.location ? el('div', { class: 'failure-sub', text: f.location }) : null,
      f.error ? el('pre', { text: f.error }) : null);
  }

  function failuresPanel(d) {
    const list = d.topFailures;
    const shown = state.showAllFailures ? list : list.slice(0, 6);
    return el('section', { class: 'panel' },
      el('div', { class: 'panel-head' }, el('div', {}, el('h2', { text: 'Open failures' }), el('p', { text: 'Failed tests in the latest run of each module' })), list.length ? el('span', { class: 'pill failed' }, el('span', { class: 'pill-icon', text: '✕' }), `${list.length}`) : null),
      list.length
        ? el('div', {}, el('div', { class: 'failures' }, shown.map((f) => failureItem(f, true))),
            list.length > 6 ? el('button', { class: 'btn more', type: 'button', onclick: () => { state.showAllFailures = !state.showAllFailures; render(); } }, state.showAllFailures ? 'Show fewer' : `Show all ${list.length}`) : null)
        : el('div', { class: 'empty' }, el('span', { class: 'pill passed' }, el('span', { class: 'pill-icon', text: '✓' }), 'No failures in the latest runs')));
  }

  function summaryPanel(d) {
    const rows = d.modules.map((m) => {
      const r = m.lastRun;
      return el('tr', { class: 'clickable', tabindex: '0', onclick: () => { location.hash = `#/module/${encodeURIComponent(m.id)}`; }, onkeydown: (e) => { if (e.key === 'Enter') location.hash = `#/module/${encodeURIComponent(m.id)}`; } },
        el('td', { class: 'name-cell' }, el('b', { text: m.name }), el('span', { text: m.category })),
        el('td', {}, m.running ? runningPill() : pill(m.health)),
        el('td', { class: 'r num', text: r ? nf.format(r.total) : '—' }),
        el('td', { class: 'r num', text: r ? nf.format(r.passed + r.flaky) : '—' }),
        el('td', { class: 'r num', text: r ? nf.format(r.failed) : '—' }),
        el('td', { class: 'r num', text: r ? nf.format(r.skipped) : '—' }),
        el('td', { class: 'r num' }, el('b', { text: r && r.passRate != null ? `${fmtRate(r.passRate)}%` : '—' })),
        el('td', {}, r ? segBar(r, { skippedLabel: r.skippedLabel, title: m.name }) : el('span', { class: 'muted', text: '—' })),
        el('td', { class: 'r num', text: r ? dur(r.durationMs) : '—' }),
        el('td', { title: r ? when(r.startedAt) : '' , text: r ? ago(r.startedAt) : '—' }));
    });
    return el('section', { class: 'panel' },
      el('div', { class: 'panel-head' }, el('div', {}, el('h2', { text: 'Module summary' }), el('p', { text: 'Latest run per module. Select a row for details.' }))),
      el('div', { class: 'table-wrap' }, el('table', {},
        el('thead', {}, el('tr', {}, ['Module', 'Status', 'Tests', 'Passed', 'Failed', 'Skipped', 'Pass rate', 'Result', 'Duration', 'Last run'].map((h, i) => el('th', { class: [2, 3, 4, 5, 6, 8].includes(i) ? 'r' : null, text: h })))),
        el('tbody', {}, rows))));
  }

  // ---------- module detail ----------
  function renderModule(m, route) {
    const base = `#/module/${encodeURIComponent(m.id)}`;
    const runView = route.view === 'run';
    const subtabs = el('div', { class: 'subtabs' },
      el('a', { class: 'subtab', href: base, 'aria-current': runView ? null : 'page' }, 'Results'),
      m.console ? el('a', { class: 'subtab', href: `${base}/run`, 'aria-current': runView ? 'page' : null }, 'Run tests', m.running ? el('span', { class: 'dot running', 'aria-hidden': 'true' }) : null) : null);
    const titleBlock = el('div', {},
      el('a', { class: 'back', href: '#/' }, '← Overview'),
      el('div', { class: 'detail-title' }, el('h1', { text: m.name }), m.running ? runningPill() : null, pill(m.health), m.stale ? el('span', { class: 'pill stale' }, el('span', { class: 'pill-icon', text: '!' }), 'Stale') : null),
      el('div', { class: 'sub', text: m.category }));

    if (runView) {
      const c = m.console;
      const actions = el('div', { class: 'detail-actions' },
        c && c.reachable ? el('button', { class: 'btn', type: 'button', onclick: () => reloadConsole(m.id) }, 'Reload console') : null,
        el('a', { class: 'btn btn-primary', href: base }, 'View results'));
      const notice = !c
        ? el('div', { class: 'notice' }, el('div', {}, el('b', { text: 'No execution console configured' }), el('span', { text: 'Add a "consoleUrl" for this module in config/command-center.json.' })))
        : !c.reachable
          ? el('div', { class: 'notice' }, el('div', {},
              el('b', { text: 'The execution console is not running' }),
              el('span', {}, `Nothing answered at ${c.url}. Start it, then press refresh at the top of the page.`),
              c.startHint ? el('code', { class: 'hint-code', text: c.startHint }) : null))
          : null;
      return el('div', { class: 'stack run-stack' }, el('div', { class: 'detail-head' }, titleBlock, actions), subtabs, notice);
    }

    const runs = m.runs;
    const selId = state.selectedRun[m.id];
    const run = runs.find((r) => r.id === selId) || runs[0] || null;
    const isLatest = run && runs[0] && run.id === runs[0].id;

    const head = el('div', { class: 'detail-head' },
      titleBlock,
      el('div', { class: 'detail-actions' },
        run && run.reportUrl ? el('a', { class: 'btn', href: run.reportUrl, target: '_blank', rel: 'noopener' }, 'Open report') : null,
        ...(run ? run.links.map((l) => el('a', { class: 'btn', href: l.url, target: '_blank', rel: 'noopener' }, l.label)) : []),
        m.console ? el('a', { class: 'btn btn-primary', href: `${base}/run` }, 'Run tests') : null));

    const notices = [
      ...m.connection.problems.map((p) => el('div', { class: 'notice' }, el('div', {}, el('b', { text: 'Results source unavailable' }), el('span', { text: p })))),
      ...m.connection.warnings.map((w) => el('div', { class: 'notice info' }, el('div', {}, el('b', { text: 'Note' }), el('span', { text: w })))),
    ];

    if (!run) {
      return el('div', { class: 'stack' }, head, subtabs, ...notices,
        el('section', { class: 'panel' }, el('div', { class: 'empty' }, 'No results yet. Run this module from the Run tests tab and the results will appear here automatically.')));
    }

    const tile = (label, value, foot, dotClass) => el('div', { class: 'kpi' },
      el('div', { class: 'kpi-label' }, dotClass ? el('span', { class: `dot ${dotClass}`, 'aria-hidden': 'true' }) : null, label),
      el('div', { class: 'kpi-value num', text: value }),
      foot ? el('div', { class: 'kpi-foot' }, foot) : null);

    const deltaForRun = (() => {
      const idx = runs.indexOf(run);
      const prev = runs.slice(idx + 1).find((r) => r.passRate != null);
      return prev && run.passRate != null ? Math.round((run.passRate - prev.passRate) * 10) / 10 : null;
    })();

    const runInfo = el('section', { class: 'panel' },
      el('div', { class: 'panel-head' },
        el('div', {}, el('h2', { text: isLatest ? 'Latest run' : 'Selected run' }), el('p', { text: when(run.startedAt) })),
        pill(run.status, RUN)),
      el('div', { class: 'run-meta' },
        el('span', {}, 'Source ', el('b', { text: run.source })),
        run.labels.length ? el('span', {}, 'Scope ', el('b', { text: run.labels.join(' · ') })) : null,
        run.scope ? el('span', { style: 'min-width:0;overflow-wrap:anywhere' }, 'Covered ', el('b', { text: run.scope.length > 160 ? `${run.scope.slice(0, 160)}…` : run.scope })) : null,
        ...run.notes.map((n) => el('span', { text: n }))),
      el('div', { style: 'margin-top:14px' }, segBar(run, { lg: true, skippedLabel: run.skippedLabel, title: 'This run' })));

    const breakdown = el('section', { class: 'panel' },
      el('div', { class: 'panel-head' }, el('div', {}, el('h2', { text: run.breakdownTitle }), el('p', { text: 'Pass / fail split within this run' }))),
      run.breakdown.length
        ? el('div', { class: 'rows' }, run.breakdown
            .slice()
            .sort((a, b) => (b.failed || 0) - (a.failed || 0) || (b.total || 0) - (a.total || 0))
            .slice(0, 14)
            .map((b) => {
              const ex = (b.passed || 0) + (b.flaky || 0) + (b.failed || 0);
              const rate = ex ? Math.round((((b.passed || 0) + (b.flaky || 0)) / ex) * 1000) / 10 : null;
              return el('div', { class: 'row-item' },
                el('div', { class: 'row-label', title: b.label, text: b.label }),
                el('div', { class: 'row-value num', text: rate == null ? '—' : `${fmtRate(rate)}%` }),
                segBar(b, { skippedLabel: 'Not run / not applicable', title: b.label }));
            }))
        : el('div', { class: 'empty', text: 'No breakdown is available for this run.' }));

    const failures = el('section', { class: 'panel' },
      el('div', { class: 'panel-head' }, el('div', {}, el('h2', { text: 'Failures' }), el('p', { text: run.failures.length ? `${plural(run.failures.length, 'failed test')} in this run` : 'Nothing failed in this run' }))),
      run.failures.length
        ? el('div', { class: 'failures' }, run.failures.slice(0, 30).map((f) => failureItem(f, false)))
        : el('div', { class: 'empty' }, el('span', { class: 'pill passed' }, el('span', { class: 'pill-icon', text: '✓' }), 'All executed tests passed')));

    const trend = el('section', { class: 'panel' },
      el('div', { class: 'panel-head' }, el('div', {}, el('h2', { text: 'Pass rate by run' }), el('p', { text: `Last ${plural(runs.length, 'run')}, oldest to newest` }))),
      runs.length > 1 ? lineChart(runPoints(runs), { target: state.data.thresholds.healthy, height: 220, ariaLabel: `${m.name} pass rate by run` }) : el('div', { class: 'empty', text: 'The trend appears after the second run.' }));

    const history = el('section', { class: 'panel' },
      el('div', { class: 'panel-head' }, el('div', {}, el('h2', { text: 'Run history' }), el('p', { text: 'Select a run to inspect it above' }))),
      el('div', { class: 'table-wrap' }, el('table', {},
        el('thead', {}, el('tr', {}, ['Started', 'Scope', 'Status', 'Tests', 'Passed', 'Failed', run.skippedLabel, 'Pass rate', 'Duration', 'Report'].map((h, i) => el('th', { class: [3, 4, 5, 6, 7, 8].includes(i) ? 'r' : null, text: h })))),
        el('tbody', {}, runs.map((r) => el('tr', {
          class: `clickable${r.id === run.id ? ' selected' : ''}`, tabindex: '0',
          onclick: () => { state.selectedRun[m.id] = r.id; render(); window.scrollTo({ top: 0, behavior: 'smooth' }); },
          onkeydown: (e) => { if (e.key === 'Enter') { state.selectedRun[m.id] = r.id; render(); } },
        },
          el('td', { title: ago(r.startedAt), text: when(r.startedAt) }),
          el('td', { text: r.labels.join(' · ') || '—' }),
          el('td', {}, pill(r.status, RUN)),
          el('td', { class: 'r num', text: nf.format(r.total) }),
          el('td', { class: 'r num', text: nf.format(r.passed + r.flaky) }),
          el('td', { class: 'r num', text: nf.format(r.failed) }),
          el('td', { class: 'r num', text: nf.format(r.skipped) }),
          el('td', { class: 'r num' }, el('b', { text: r.passRate == null ? '—' : `${fmtRate(r.passRate)}%` })),
          el('td', { class: 'r num', text: dur(r.durationMs) }),
          el('td', {}, r.reportUrl ? el('a', { href: r.reportUrl, target: '_blank', rel: 'noopener', onclick: (e) => e.stopPropagation() }, 'Open') : el('span', { class: 'muted', text: '—' }))))))));

    return el('div', { class: 'stack' }, head, subtabs, ...notices,
      el('section', { class: 'kpis six', 'aria-label': 'Run figures' },
        tile('Pass rate', run.passRate == null ? '—' : `${fmtRate(run.passRate)}%`, delta(deltaForRun) || (isLatest ? 'Latest run' : 'Selected run')),
        tile('Tests', nf.format(run.total), run.labels.join(' · ') || run.source),
        tile('Passed', nf.format(run.passed + run.flaky), run.flaky ? `${run.flaky} on retry` : null, 'passed'),
        tile('Failed', nf.format(run.failed), null, 'failed'),
        tile(run.skippedLabel, nf.format(run.skipped), null, 'skipped'),
        tile('Duration', dur(run.durationMs), ago(run.startedAt))),
      runInfo,
      el('div', { class: 'grid-2 even' }, trend, breakdown),
      failures,
      history);
  }

  // ---------- data ----------
  async function load(force) {
    if (state.loading) return;
    state.loading = true;
    const btn = document.getElementById('refresh');
    if (force) btn.classList.add('spinning');
    try {
      const res = await fetch(`/api/overview${force ? '?refresh=1' : ''}`, { cache: 'no-store' });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
      state.data = body;
      state.error = null;
    } catch (e) {
      state.error = e.message || 'The command center server is not reachable.';
    } finally {
      state.loading = false;
      btn.classList.remove('spinning');
    }
    const y = window.scrollY;
    render();
    window.scrollTo(0, y);
  }

  // ---------- theme ----------
  const themeBtn = document.getElementById('theme');
  const ICONS = {
    system: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><rect x="3" y="4" width="18" height="12" rx="2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M8 20h8M12 16v4" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
    light: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><circle cx="12" cy="12" r="4" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
    dark: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>',
  };
  function getTheme() { try { return localStorage.getItem('qcc-theme') || 'system'; } catch { return 'system'; } }
  function applyTheme(mode) {
    if (mode === 'system') delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = mode;
    themeBtn.innerHTML = ICONS[mode];
    themeBtn.title = `Theme: ${mode} (click to change)`;
    try { localStorage.setItem('qcc-theme', mode); } catch { /* storage unavailable */ }
  }
  themeBtn.addEventListener('click', () => {
    const order = ['system', 'light', 'dark'];
    applyTheme(order[(order.indexOf(getTheme()) + 1) % order.length]);
  });
  applyTheme(getTheme());

  // ---------- wiring ----------
  document.getElementById('refresh').addEventListener('click', () => load(true));
  window.addEventListener('hashchange', () => { state.showAllFailures = false; render(); window.scrollTo(0, 0); });
  let resizeTimer;
  window.addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => { drawCharts(); sizeConsole(); }, 120); });
  window.addEventListener('scroll', hideTip, { passive: true });
  setInterval(updateStamp, 15000);
  setInterval(() => { if (!document.hidden) load(false); }, 30000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) load(false); });
  load(false);
})();
