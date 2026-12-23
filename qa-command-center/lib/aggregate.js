'use strict';

const { passRate } = require('./util');

const ADAPTERS = {
  hub: require('./adapters/hub'),
  'playwright-json': require('./adapters/playwright'),
  melon: require('./adapters/melon'),
  visual: require('./adapters/visual'),
  'mobile-panel': require('./adapters/mobile'),
};

const DAY = 24 * 60 * 60 * 1000;
const time = (iso) => {
  const t = new Date(iso).getTime();
  return Number.isFinite(t) ? t : 0;
};

/** Runs every source of one module. A failing source is reported, never fatal. */
async function collectModule(mod, ctx) {
  const all = [];
  const problems = [];
  const warnings = [];
  let running = false;
  for (const source of mod.sources || []) {
    const adapter = ADAPTERS[source.type];
    if (!adapter) {
      problems.push(`Unknown source type "${source.type}".`);
      continue;
    }
    try {
      const out = await adapter.collect(source, ctx);
      all.push(...(out.runs || []));
      running = running || Boolean(out.running);
      if (out.warning) warnings.push(out.warning);
    } catch (e) {
      problems.push(e.message);
    }
  }
  // The same run can be seen by two sources (hub history and the repo's own report file).
  // The first source listed wins, because the hub's record carries report links.
  // Runs where nothing executed (everything skipped, aborted at start, or a test listing) are
  // not executions and would only add noise to trends.
  const seen = new Set();
  const runs = all
    .filter((r) => r.status !== 'empty' || r.stopped)
    .filter((r) => (seen.has(r.id) ? false : seen.add(r.id)))
    .sort((a, b) => time(b.startedAt) - time(a.startedAt))
    .slice(0, ctx.historyPerModule);

  const lastRun = runs[0] || null;
  const previous = runs.find((r, i) => i > 0 && r.passRate != null) || null;
  const t = ctx.thresholds;
  let health;
  if (!lastRun) health = problems.length ? 'disconnected' : 'no-data';
  else if (lastRun.passRate == null) health = 'no-data';
  else if (lastRun.passRate >= t.healthy) health = 'healthy';
  else if (lastRun.passRate >= t.atRisk) health = 'at-risk';
  else health = 'failing';

  const lastTime = lastRun ? time(lastRun.finishedAt || lastRun.startedAt) : 0;
  return {
    id: mod.id,
    name: mod.name,
    category: mod.category || '',
    consoleUrl: mod.consoleUrl || null,
    health,
    running,
    stale: Boolean(lastRun) && Date.now() - lastTime > t.staleDays * DAY,
    connection: { ok: problems.length === 0, problems, warnings },
    lastRun,
    delta: lastRun && previous && lastRun.passRate != null ? Math.round((lastRun.passRate - previous.passRate) * 10) / 10 : null,
    runs,
  };
}

function verdictFor(modules, t) {
  const withData = modules.filter((m) => m.lastRun && m.lastRun.passRate != null);
  const failing = modules.filter((m) => m.health === 'failing');
  const atRisk = modules.filter((m) => m.health === 'at-risk');
  const stale = withData.filter((m) => m.stale);
  const silent = modules.filter((m) => m.health === 'no-data' || m.health === 'disconnected');
  const names = (list) => list.map((m) => m.name).join(', ');
  const reasons = [];
  if (failing.length) reasons.push(`${names(failing)} below ${t.atRisk}% pass rate`);
  if (atRisk.length) reasons.push(`${names(atRisk)} between ${t.atRisk}% and ${t.healthy}%`);
  if (stale.length) reasons.push(`${names(stale)} not run in the last ${t.staleDays} days`);
  if (silent.length) reasons.push(`No results yet from ${names(silent)}`);

  if (!withData.length) return { level: 'no-data', headline: 'No results yet', reasons: ['Run any module to see its status here.'] };
  if (failing.length) return { level: 'not-ready', headline: 'Not ready', reasons };
  if (atRisk.length || stale.length) return { level: 'at-risk', headline: 'At risk', reasons };
  return {
    level: 'ready',
    headline: 'Ready',
    reasons: [`All ${withData.length} reporting modules at or above ${t.healthy}%`, ...reasons],
  };
}

/** Pass rate per calendar day (local time) over every run of every module. */
function dailyTrend(modules, days = 14) {
  const out = [];
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  for (let i = days - 1; i >= 0; i -= 1) {
    const start = new Date(today);
    start.setDate(today.getDate() - i);
    const end = new Date(start);
    end.setDate(start.getDate() + 1);
    const bucket = { date: start.toISOString(), passed: 0, failed: 0, flaky: 0, runs: 0, modules: new Set() };
    for (const m of modules) {
      for (const r of m.runs) {
        const t = time(r.startedAt);
        if (t >= start.getTime() && t < end.getTime()) {
          bucket.passed += r.passed;
          bucket.failed += r.failed;
          bucket.flaky += r.flaky;
          bucket.runs += 1;
          bucket.modules.add(m.name);
        }
      }
    }
    out.push({
      date: bucket.date,
      runs: bucket.runs,
      executed: bucket.passed + bucket.failed + bucket.flaky,
      passed: bucket.passed + bucket.flaky,
      failed: bucket.failed,
      passRate: passRate(bucket),
      modules: [...bucket.modules],
    });
  }
  return out;
}

async function collect(config) {
  const ctx = { historyPerModule: config.historyPerModule || 20, thresholds: config.thresholds };
  const modules = await Promise.all((config.modules || []).map((m) => collectModule(m, ctx)));

  const latest = modules.map((m) => m.lastRun).filter(Boolean);
  const sum = (k) => latest.reduce((a, r) => a + (r[k] || 0), 0);
  const totals = { total: sum('total'), passed: sum('passed'), failed: sum('failed'), flaky: sum('flaky'), skipped: sum('skipped') };
  const reporting = modules.filter((m) => m.lastRun && m.lastRun.passRate != null);
  const newest = modules
    .filter((m) => m.lastRun)
    .sort((a, b) => time(b.lastRun.startedAt) - time(a.lastRun.startedAt))[0];

  const activity = modules
    .flatMap((m) => m.runs.map((r) => ({ moduleId: m.id, moduleName: m.name, runId: r.id, startedAt: r.startedAt, durationMs: r.durationMs, total: r.total, passed: r.passed + r.flaky, failed: r.failed, passRate: r.passRate, status: r.status, labels: r.labels })))
    .sort((a, b) => time(b.startedAt) - time(a.startedAt))
    .slice(0, 12);

  const topFailures = modules
    .flatMap((m) => (m.lastRun ? m.lastRun.failures.map((f) => ({ ...f, moduleId: m.id, moduleName: m.name, startedAt: m.lastRun.startedAt })) : []))
    .slice(0, 50);

  return {
    generatedAt: new Date().toISOString(),
    branding: config.branding || {},
    thresholds: config.thresholds,
    refreshSeconds: config.refreshSeconds,
    executionConsoleUrl: config.executionConsoleUrl || null,
    overall: {
      ...totals,
      passRate: passRate(totals),
      modules: modules.length,
      reporting: reporting.length,
      healthy: modules.filter((m) => m.health === 'healthy').length,
      running: modules.filter((m) => m.running).map((m) => m.name),
      lastExecution: newest ? { moduleId: newest.id, moduleName: newest.name, startedAt: newest.lastRun.startedAt } : null,
      verdict: verdictFor(modules, config.thresholds),
    },
    trend: dailyTrend(modules),
    activity,
    topFailures,
    modules,
  };
}

module.exports = { collect };
