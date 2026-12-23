'use strict';

const fs = require('fs');
const path = require('path');
const { getJson, readJson, cleanError, makeRun } = require('../util');

// Finished runs do not change, so their parsed reports are kept. Recent ones are re-read because
// Tlogs validation can complete after the sweep itself.
const cache = new Map();
const RECHECK_MS = 24 * 60 * 60 * 1000;

const CHECKS = [
  ['Launch', 'Launch'],
  ['Bet Placed', 'Bet placed'],
  ['Tlogs', 'Tlogs'],
];

const norm = (v) => String(v == null ? '' : v).trim().toLowerCase();

/** A sweep / batch report: one row per game with Pass / Fail / Pending / NA per check. */
function fromRows(entry, report, base) {
  let passed = 0;
  let failed = 0;
  let pending = 0;
  let notRun = 0;
  const failures = [];
  const perCheck = CHECKS.map(([, label]) => ({ label, total: 0, passed: 0, failed: 0, skipped: 0 }));
  for (const row of report.rows || []) {
    if (!String(row['Game Name'] || '').trim()) continue;
    const values = CHECKS.map(([col]) => norm(row[col]));
    if (!values[0]) {
      notRun += 1;
      continue;
    }
    values.forEach((v, i) => {
      const c = perCheck[i];
      c.total += 1;
      if (v === 'pass') c.passed += 1;
      else if (v === 'fail') c.failed += 1;
      else c.skipped += 1;
    });
    const failedChecks = CHECKS.filter((_, i) => values[i] === 'fail').map(([, label]) => label);
    if (failedChecks.length) {
      failed += 1;
      failures.push({
        title: String(row['Game Name']).trim(),
        location: [row.Provider, row.Brand, row.Region].filter(Boolean).join(' · '),
        error: cleanError(row.Error || row.Remark || `${failedChecks.join(', ')} failed`),
        tag: failedChecks.join(', '),
      });
    } else if (values[2] === 'pending') pending += 1;
    else passed += 1;
  }
  const regions = [...new Set((report.reports || entry.reports || []).map((r) => r.region).filter(Boolean))];
  const brands = [...new Set((report.reports || entry.reports || []).map((r) => r.brand).filter(Boolean))];
  const reportFile = report.report || entry.report;
  return makeRun({
    id: entry.run_id,
    source: 'Slot automation',
    startedAt: entry.started_at,
    total: passed + failed + pending,
    passed,
    failed,
    skipped: pending,
    skippedLabel: 'Awaiting Tlogs',
    labels: [...brands, ...regions],
    scope: entry.game || '',
    notes: [
      pending ? `${pending} game${pending === 1 ? '' : 's'} awaiting Tlogs validation` : '',
      notRun ? `${notRun} game${notRun === 1 ? '' : 's'} not run` : '',
    ],
    breakdown: perCheck.filter((c) => c.total),
    breakdownTitle: 'By check',
    failures,
    reportUrl: reportFile ? `${base}/dsc-report/file/${encodeURIComponent(reportFile)}` : null,
  });
}

/** A single-game run: results.json with a summary and one entry per check. */
function fromSingle(entry, data) {
  const summary = data.summary || {};
  const results = data.results || [];
  return makeRun({
    id: entry.run_id,
    source: 'Slot automation',
    startedAt: summary.started_at || entry.started_at,
    durationMs: Number.isFinite(summary.duration_s) ? Math.round(summary.duration_s * 1000) : null,
    total: summary.total ?? results.length,
    passed: summary.passed ?? results.filter((r) => r.passed).length,
    failed: summary.failed ?? results.filter((r) => r.passed === false).length,
    skipped: summary.skipped || 0,
    labels: [entry.brand, entry.region],
    scope: entry.game || '',
    breakdown: results.map((r) => ({ label: r.name, total: 1, passed: r.passed ? 1 : 0, failed: r.passed === false ? 1 : 0, skipped: r.passed == null ? 1 : 0 })),
    breakdownTitle: 'By check',
    failures: results.filter((r) => r.passed === false).map((r) => ({ title: r.name, location: entry.game || '', error: cleanError(r.details) })),
  });
}

/** Offline fallback: per-game results.json files inside the run folder. */
function fromFiles(entry, runsDir) {
  const dir = path.join(runsDir, entry.run_id);
  const files = [];
  const walk = (d, depth) => {
    if (depth > 4) return;
    let list;
    try {
      list = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of list) {
      if (e.isDirectory()) walk(path.join(d, e.name), depth + 1);
      else if (e.name === 'results.json') files.push(path.join(d, e.name));
    }
  };
  walk(dir, 0);
  if (!files.length) return null;
  let passed = 0;
  let failed = 0;
  const failures = [];
  for (const f of files) {
    try {
      const data = readJson(f);
      const s = data.summary || {};
      if ((s.failed || 0) > 0) {
        failed += 1;
        const bad = (data.results || []).filter((r) => r.passed === false).map((r) => r.name);
        failures.push({ title: path.basename(path.dirname(f)).replace(/^\d+_/, '').replace(/-/g, ' '), location: '', error: bad.join(', ') });
      } else passed += 1;
    } catch {
      /* skip unreadable file */
    }
  }
  return makeRun({
    id: entry.run_id,
    source: 'Slot automation (files)',
    startedAt: entry.started_at,
    total: passed + failed,
    passed,
    failed,
    labels: [entry.brand, entry.region],
    scope: entry.game || '',
    failures,
  });
}

async function collect(source, ctx) {
  const base = String(source.url || '').replace(/\/$/, '');
  let index;
  let online = true;
  try {
    index = await getJson(`${base}/api/runs`);
  } catch {
    online = false;
    try {
      index = readJson(path.join(source.runsDir, 'index.json'));
    } catch {
      throw new Error('Slot dashboard is not running and its run index could not be read.');
    }
  }
  const entries = (Array.isArray(index) ? index : []).slice(0, ctx.historyPerModule);
  const runs = [];
  for (const entry of entries) {
    if (!entry || !entry.run_id) continue;
    const cached = cache.get(entry.run_id);
    const age = Date.now() - new Date(entry.started_at).getTime();
    if (cached && (age > RECHECK_MS || !online)) {
      runs.push(cached);
      continue;
    }
    let run = null;
    if (online) {
      try {
        const report = await getJson(`${base}/api/report/${encodeURIComponent(entry.run_id)}`, 8000);
        run = report.rows ? fromRows(entry, report, base) : fromSingle(entry, report);
      } catch {
        run = null; // report not written yet, or the run produced none
      }
    }
    if (!run && source.runsDir) run = fromFiles(entry, source.runsDir);
    if (run) {
      cache.set(entry.run_id, run);
      runs.push(run);
    }
  }

  let running = false;
  if (online) {
    try {
      const status = await getJson(`${base}/api/status`, 1500);
      running = norm(status.status) === 'running';
    } catch {
      running = false;
    }
  }
  return { runs, running, warning: online ? null : 'Slot dashboard is offline. Showing results read from its run folder.' };
}

module.exports = { collect };
