'use strict';

const { getJson, makeRun } = require('../util');

/** The mobile control panel's report list, per app. Read-only HTTP calls. */
async function collect(source, ctx) {
  const base = String(source.url || '').replace(/\/$/, '');
  let body;
  try {
    body = await getJson(`${base}/api/apps`);
  } catch (e) {
    const msg = (e.body && e.body.error) || e.message || '';
    if (/automation folder/i.test(msg)) {
      throw new Error('The mobile control panel is running but no automation platform is connected. Set the platform folder in its Settings.');
    }
    throw new Error('The mobile control panel is not reachable. Start it to see mobile results here.');
  }
  const apps = body.apps || (body.data && body.data.apps) || [];
  const runs = [];
  for (const app of apps) {
    const pkg = typeof app === 'string' ? app : app.package || app.pkg || app.id || app.name;
    if (!pkg) continue;
    let reports = [];
    try {
      const res = await getJson(`${base}/api/apps/${encodeURIComponent(pkg)}/reports`);
      reports = res.reports || (res.data && res.data.reports) || [];
    } catch {
      continue;
    }
    for (const r of reports.slice(0, ctx.historyPerModule)) {
      if (r.total == null && r.passed == null) continue;
      const passed = r.passed || 0;
      const failed = r.failed || 0;
      runs.push(
        makeRun({
          id: `${pkg}:${r.file}`,
          source: 'Mobile automation',
          startedAt: r.generatedAt || r.modifiedAt,
          total: r.total ?? passed + failed,
          passed,
          failed,
          labels: [pkg],
          scope: (r.modules || []).map((m) => (typeof m === 'string' ? m : m && (m.name || m.module))).filter(Boolean).join(', '),
          reportUrl: r.url ? base + r.url : null,
        })
      );
    }
  }
  return { runs };
}

module.exports = { collect };
