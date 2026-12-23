'use strict';

const fs = require('fs');

const ANSI = /\u001b\[[0-9;]*m/g;

/** Reads a Playwright JSON report into totals, per-file counts and the first failures. */
function parsePlaywrightJson(file) {
  const report = JSON.parse(fs.readFileSync(file, 'utf8'));
  const perFile = {};
  const failures = [];

  const visit = (suite, fileHint) => {
    const file = suite.file || fileHint;
    for (const spec of suite.specs || []) {
      for (const test of spec.tests || []) {
        const key = spec.file || file || 'unknown';
        const row = (perFile[key] ||= { file: key, total: 0, passed: 0, failed: 0, flaky: 0, skipped: 0 });
        row.total += 1;
        if (test.status === 'expected') row.passed += 1;
        else if (test.status === 'flaky') { row.flaky += 1; row.passed += 1; }
        else if (test.status === 'unexpected') {
          row.failed += 1;
          const last = (test.results || []).slice(-1)[0] || {};
          const message = (last.error && last.error.message) || (last.errors && last.errors[0] && last.errors[0].message) || '';
          failures.push({ title: spec.title, file: key, browser: test.projectName || '', error: message.replace(ANSI, '').split('\n').slice(0, 4).join('\n') });
        } else row.skipped += 1;
      }
    }
    for (const child of suite.suites || []) visit(child, file);
  };
  for (const suite of report.suites || []) visit(suite);

  const files = Object.values(perFile);
  const sum = (k) => files.reduce((a, f) => a + f[k], 0);
  return { total: sum('total'), passed: sum('passed'), failed: sum('failed'), flaky: sum('flaky'), skipped: sum('skipped'), files, failures: failures.slice(0, 50), source: 'json' };
}

/** Falls back to the list reporter's closing summary ("12 passed", "2 failed"...). */
function parseSummaryFromLog(lines) {
  const text = lines.join('\n').replace(ANSI, '');
  const grab = (word) => {
    const all = [...text.matchAll(new RegExp(`(\\d+)\\s+${word}`, 'g'))];
    return all.length ? Number(all[all.length - 1][1]) : 0;
  };
  const passed = grab('passed');
  const failed = grab('failed');
  const flaky = grab('flaky');
  const skipped = grab('skipped');
  return { total: passed + failed + flaky + skipped, passed: passed + flaky, failed, flaky, skipped, files: [], failures: [], source: 'log' };
}

/** Live counting from list-reporter lines while a run is in progress. */
function classifyLine(line) {
  const clean = line.replace(ANSI, '');
  if (/^\s*(✓|ok)\s+\d+\s/.test(clean)) return 'passed';
  if (/^\s*(✘|x)\s+\d+\s/.test(clean)) return 'failed';
  if (/^\s*-\s+\d+\s/.test(clean)) return 'skipped';
  return null;
}

module.exports = { parsePlaywrightJson, parseSummaryFromLog, classifyLine };
