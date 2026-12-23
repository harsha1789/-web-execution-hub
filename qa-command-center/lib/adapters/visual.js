'use strict';

const fs = require('fs');
const path = require('path');
const { readJson, makeRun } = require('../util');

/** Visual-regression reports (one JSON per run). Baseline captures count as not compared. */
async function collect(source) {
  let files;
  try {
    files = fs.readdirSync(source.resultsDir).filter((f) => f.endsWith('.json'));
  } catch (e) {
    if (e.code === 'ENOENT') return { runs: [] };
    throw e;
  }
  const ui = String(source.uiUrl || '').replace(/\/$/, '');
  const runs = [];
  for (const file of files) {
    let report;
    try {
      report = readJson(path.join(source.resultsDir, file));
    } catch {
      continue;
    }
    const results = Array.isArray(report.results) ? report.results : [];
    const groups = new Map();
    let passed = 0;
    let failed = 0;
    let skipped = 0;
    const failures = [];
    for (const r of results) {
      const status = String(r.status || '').toLowerCase();
      const label = String(r.name || r.filename || 'Screen').split(/\s[-–·]\s/)[0];
      const g = groups.get(label) || { label, total: 0, passed: 0, failed: 0, skipped: 0 };
      groups.set(label, g);
      g.total += 1;
      if (status === 'pass') {
        passed += 1;
        g.passed += 1;
      } else if (status === 'fail' || status === 'error') {
        failed += 1;
        g.failed += 1;
        const diff = r.diffPercentage ?? r.mismatch ?? (r.diffPixels != null ? `${r.diffPixels} px` : null);
        failures.push({
          title: r.name || r.filename || 'Screen',
          location: report.site || report.url || '',
          error: status === 'error' ? r.error || 'Comparison could not run' : `Visual difference detected${diff != null ? ` (${diff}${typeof diff === 'number' ? '%' : ''})` : ''}`,
        });
      } else {
        skipped += 1;
        g.skipped += 1;
      }
    }
    const durationMs = parseFloat(report.duration) * 1000;
    runs.push(
      makeRun({
        id: report.id || file,
        source: 'Visual testing',
        startedAt: report.timestamp,
        durationMs: Number.isFinite(durationMs) ? Math.round(durationMs) : null,
        total: results.length,
        passed,
        failed,
        skipped,
        skippedLabel: 'New baseline',
        labels: [report.site],
        scope: report.url || '',
        breakdown: [...groups.values()],
        breakdownTitle: 'By viewport / screen',
        failures,
        reportUrl: ui && report.id ? `${ui}/report/${encodeURIComponent(report.id)}` : null,
      })
    );
  }
  return { runs };
}

module.exports = { collect };
