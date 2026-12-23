'use strict';

const fs = require('fs');
const path = require('path');
const { glob, readJson, cleanError, makeRun } = require('../util');

/** Shortens "src/regions/ZA/tests/smoke/login/login.spec.ts" to "login/login.spec.ts". */
function shortFile(file) {
  const parts = String(file || 'tests').split(/[\\/]/);
  return parts.slice(-2).join('/');
}

/**
 * Parses a Playwright JSON report into counts per spec file and a list of failures.
 * Shared by the hub adapter (for fallbacks) and the repo-report adapter.
 */
function parsePlaywrightReport(json) {
  const rows = new Map();
  const failures = [];
  const visit = (suite, fileHint) => {
    const file = suite.file || fileHint;
    for (const spec of suite.specs || []) {
      const key = shortFile(file || spec.file);
      const row = rows.get(key) || { label: key, total: 0, passed: 0, failed: 0, flaky: 0, skipped: 0 };
      rows.set(key, row);
      for (const test of spec.tests || []) {
        row.total += 1;
        if (test.status === 'expected') row.passed += 1;
        else if (test.status === 'flaky') row.flaky += 1;
        else if (test.status === 'unexpected') {
          row.failed += 1;
          const last = (test.results || []).slice(-1)[0] || {};
          const error = (last.error && (last.error.message || last.error.value)) || ((last.errors || [])[0] || {}).message || '';
          failures.push({ title: spec.title, location: key, error: cleanError(error) });
        } else row.skipped += 1;
      }
    }
    for (const child of suite.suites || []) visit(child, file);
  };
  for (const suite of json.suites || []) visit(suite, suite.file);

  const breakdown = [...rows.values()];
  const sum = (k) => breakdown.reduce((a, r) => a + r[k], 0);
  const stats = json.stats || {};
  const counts = breakdown.length
    ? { total: sum('total'), passed: sum('passed'), failed: sum('failed'), flaky: sum('flaky'), skipped: sum('skipped') }
    : {
        passed: stats.expected || 0,
        failed: stats.unexpected || 0,
        flaky: stats.flaky || 0,
        skipped: stats.skipped || 0,
        total: (stats.expected || 0) + (stats.unexpected || 0) + (stats.flaky || 0) + (stats.skipped || 0),
      };
  return { counts, breakdown, failures, stats };
}

/**
 * Playwright JSON reports a repo writes on its own (runs started from a terminal or CI rather
 * than the hub). Read-only: files are only listed and parsed.
 */
async function collect(source) {
  const files = glob(source.root, source.pattern);
  const runs = [];
  for (const file of files) {
    let json;
    let stat;
    try {
      stat = fs.statSync(file);
      json = readJson(file);
    } catch {
      continue; // half-written or not a Playwright report
    }
    if (!json || !Array.isArray(json.suites)) continue;
    const { counts, breakdown, failures, stats } = parsePlaywrightReport(json);
    const rel = path.relative(source.root, file).split(path.sep).join('/');
    const idMatch = /-(\d{10,})\.json$/.exec(file);
    const label = source.labelFromPath ? (new RegExp(source.labelFromPath).exec(rel) || [])[1] : null;
    const durationMs = Number.isFinite(stats.duration) ? Math.round(stats.duration) : null;
    const startedAt = stats.startTime || new Date(stat.mtimeMs - (durationMs || 0)).toISOString();
    runs.push(
      makeRun({
        id: idMatch ? idMatch[1] : `file:${rel}:${Math.round(stat.mtimeMs)}`,
        source: 'Repository report',
        startedAt,
        finishedAt: stat.mtime.toISOString(),
        durationMs,
        ...counts,
        labels: [label],
        breakdown,
        breakdownTitle: 'By spec file',
        failures,
      })
    );
  }
  return { runs };
}

module.exports = { collect, parsePlaywrightReport, shortFile };
