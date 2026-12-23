'use strict';

const { readJson, getJson, makeRun } = require('../util');
const { shortFile } = require('./playwright');

/** Runs started from the Web Execution Hub, read from its history file (never written to). */
async function collect(source) {
  let history;
  try {
    history = readJson(source.historyFile);
  } catch (e) {
    if (e.code === 'ENOENT') return { runs: [] };
    throw new Error(`Execution hub history could not be read: ${e.message}`);
  }
  const base = String(source.hubUrl || '').replace(/\/$/, '');
  const runs = (history.runs || [])
    .filter((r) => r.projectId === source.projectId)
    .map((r) =>
      makeRun({
        id: r.runId,
        source: 'Execution hub',
        startedAt: r.startedAt,
        finishedAt: r.finishedAt,
        durationMs: r.durationMs,
        total: r.total,
        passed: r.passed,
        failed: r.failed,
        flaky: r.flaky,
        skipped: r.skipped,
        labels: Object.values(r.inputs || {}),
        scope: (r.scripts || []).join(', '),
        breakdown: (r.files || []).map((f) => ({ label: shortFile(f.file), total: f.total, passed: f.passed, failed: f.failed, flaky: f.flaky, skipped: f.skipped })),
        breakdownTitle: 'By spec file',
        failures: (r.failures || []).map((f) => ({ title: f.title, location: shortFile(f.file), error: f.error })),
        reportUrl: r.reportUrl && base ? base + r.reportUrl : null,
        links: [r.allureUrl && base ? { label: 'Allure report', url: base + r.allureUrl } : null],
        stopped: r.status === 'Stopped',
      })
    );

  // Whether a run is in progress right now. Optional: the hub may simply be closed.
  let running = false;
  if (base) {
    try {
      const status = await getJson(`${base}/api/projects/${encodeURIComponent(source.projectId)}/status`, 1500);
      running = Boolean(status.running);
    } catch {
      running = false;
    }
  }
  return { runs, running };
}

module.exports = { collect };
