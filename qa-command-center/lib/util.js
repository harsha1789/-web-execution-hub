'use strict';

const fs = require('fs');
const path = require('path');

const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g;

/** GET a JSON document with a short timeout, so one slow tool never stalls the whole dashboard. */
async function getJson(url, timeoutMs = 4000) {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), headers: { accept: 'application/json' } });
  const text = await res.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw new Error(`${url} did not return JSON (HTTP ${res.status})`);
  }
  if (!res.ok) {
    const err = new Error((body && body.error) || `HTTP ${res.status}`);
    err.body = body;
    throw err;
  }
  return body;
}

/** Minimal glob: "*" and "?" inside path segments, no "**". Returns absolute file paths. */
function glob(root, pattern) {
  const segments = pattern.split('/').filter(Boolean);
  let current = [root];
  segments.forEach((segment, i) => {
    const re = new RegExp(`^${segment.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`);
    const last = i === segments.length - 1;
    const next = [];
    for (const dir of current) {
      let entries;
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (!re.test(entry.name)) continue;
        if (last ? entry.isFile() : entry.isDirectory()) next.push(path.join(dir, entry.name));
      }
    }
    current = next;
  });
  return current;
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

/** First few lines of an error, without terminal colour codes. */
function cleanError(message) {
  return String(message || '')
    .replace(ANSI, '')
    .split('\n')
    .map((l) => l.trimEnd())
    .filter(Boolean)
    .slice(0, 6)
    .join('\n')
    .slice(0, 700);
}

/** Pass rate over executed tests (flaky = passed on retry). Null when nothing ran. */
function passRate({ passed = 0, failed = 0, flaky = 0 }) {
  const executed = passed + failed + flaky;
  return executed ? Math.round(((passed + flaky) / executed) * 1000) / 10 : null;
}

/** A run in the one shape the dashboard understands, whatever tool produced it. */
function makeRun(fields) {
  const run = {
    id: String(fields.id),
    source: fields.source || '',
    startedAt: fields.startedAt || null,
    finishedAt: fields.finishedAt || null,
    durationMs: Number.isFinite(fields.durationMs) ? fields.durationMs : null,
    total: fields.total || 0,
    passed: fields.passed || 0,
    failed: fields.failed || 0,
    flaky: fields.flaky || 0,
    skipped: fields.skipped || 0,
    skippedLabel: fields.skippedLabel || 'Skipped',
    labels: (fields.labels || []).filter(Boolean).map(String),
    scope: fields.scope || '',
    notes: (fields.notes || []).filter(Boolean),
    breakdown: fields.breakdown || [],
    breakdownTitle: fields.breakdownTitle || 'By area',
    failures: fields.failures || [],
    reportUrl: fields.reportUrl || null,
    links: (fields.links || []).filter((l) => l && l.url),
    stopped: Boolean(fields.stopped),
  };
  run.passRate = passRate(run);
  run.status = run.stopped ? 'stopped' : run.failed > 0 ? 'failed' : run.passed + run.flaky > 0 ? 'passed' : 'empty';
  return run;
}

module.exports = { getJson, glob, readJson, cleanError, passRate, makeRun };
