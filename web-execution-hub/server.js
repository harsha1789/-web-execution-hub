'use strict';

const express = require('express');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { spawn } = require('child_process');
const { Server } = require('socket.io');

const { loadHub, getProject, normalizeInputs, resolveInputs, httpError } = require('./lib/config');
const { discover } = require('./lib/discovery');
const history = require('./lib/history');
const { Runner } = require('./lib/runner');

const hubAtStart = loadHub();
const app = express();
const server = http.createServer(app);
const io = new Server(server);
const runner = new Runner();

app.use(express.json());

const wrap = (fn) => (req, res) => {
  try {
    res.json(fn(req));
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message });
  }
};

function summary(project) {
  const base = { id: project.id, name: project.name, tagline: project.tagline || '', kind: project.kind, error: project.error || null };
  if (project.kind !== 'suite') return { ...base, url: project.url || null };
  return {
    ...base,
    framework: project.config && project.config.framework,
    inputs: project.config ? normalizeInputs(project.config) : [],
    running: runner.runningIds().includes(project.id),
    lastRun: history.latest(project.id),
  };
}

app.get('/api/hub', wrap(() => {
  const hub = loadHub();
  return { title: hub.title, subtitle: hub.subtitle, mobileDashboardUrl: hub.mobileDashboardUrl || null, projects: hub.projects.map(summary) };
}));

// Checks whether a linked tool (e.g. a mobile test console) answers, without following it anywhere.
function probe(url) {
  return new Promise((resolve) => {
    let target;
    try { target = new URL(url); } catch { return resolve({ online: false }); }
    if (!/^https?:$/.test(target.protocol)) return resolve({ online: false });
    const started = Date.now();
    const req = (target.protocol === 'https:' ? require('https') : http).get(target, { timeout: 1500 }, (res) => {
      res.resume();
      resolve({ online: res.statusCode < 500, ms: Date.now() - started });
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve({ online: false }));
  });
}

app.get('/api/overview', async (req, res) => {
  try {
    const hub = loadHub();
    const ids = new Set(hub.projects.map((p) => p.id));
    // Error text can be long; the overview only needs the first lines.
    const runs = history.all().filter((r) => ids.has(r.projectId)).map((r) => ({
      ...r,
      files: undefined,
      failures: (r.failures || []).map((f) => ({ title: f.title, file: f.file, error: String(f.error || '').split('\n')[0].slice(0, 240) })),
    }));
    const tools = Object.fromEntries(await Promise.all(hub.projects.filter((p) => p.kind !== 'suite' && p.url).map(async (p) => [p.id, await probe(p.url)])));
    res.json({ generatedAt: new Date().toISOString(), runs, tools });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/projects/:id/tests', wrap((req) => {
  const project = getProject(req.params.id);
  if (project.error) throw httpError(400, project.error);
  return { tests: discover(project, resolveInputs(project.config, req.query)) };
}));

app.post('/api/projects/:id/run', wrap((req) => {
  const project = getProject(req.params.id);
  if (project.error) throw httpError(400, project.error);
  const inputs = resolveInputs(project.config, (req.body && req.body.inputs) || {});
  const scripts = Array.isArray(req.body && req.body.scripts) ? req.body.scripts.map(String) : [];
  return runner.start(project, inputs, scripts);
}));

app.post('/api/projects/:id/stop', wrap((req) => {
  runner.stop(req.params.id);
  return { stopping: true };
}));

app.get('/api/projects/:id/status', wrap((req) => runner.status(req.params.id)));
app.get('/api/projects/:id/history', wrap((req) => history.forProject(req.params.id)));

app.use('/reports', express.static(path.join(__dirname, 'data', 'reports')));
app.use(express.static(path.join(__dirname, 'public')));

for (const event of ['start', 'log', 'progress', 'end', 'update']) {
  runner.on(event, (payload) => io.emit(`run:${event}`, payload));
}

// ---------- restart ----------
// Under start.js, exiting with RESTART_CODE makes the supervisor start a fresh server.
// Started directly with `node server.js`, the hub launches the supervisor itself before exiting.
const SUPERVISED = process.env.HUB_SUPERVISED === '1';
const RESTART_CODE = 75;
let restarting = false;

app.post('/api/restart', (req, res) => {
  // A custom header can't be sent cross-origin without CORS, so other sites can't trigger this.
  if (req.get('X-Hub-Action') !== 'restart') return res.status(400).json({ error: 'Restart requests must come from the dashboard.' });
  if (restarting) return res.json({ restarting: true });
  restarting = true;
  const running = runner.runningIds();
  for (const id of running) { try { runner.stop(id); } catch { /* already finishing */ } }
  res.json({ restarting: true, stoppedRuns: running.length });
  console.log(`\n↻ Restart requested from the dashboard${running.length ? ` (stopping ${running.length} run(s))` : ''}.`);

  // Give stopped runs up to 5 seconds to finish and save their results.
  const deadline = Date.now() + 5000;
  const timer = setInterval(() => {
    if (runner.runningIds().length && Date.now() < deadline) return;
    clearInterval(timer);
    if (!SUPERVISED) {
      const log = fs.openSync(path.join(__dirname, 'data', 'hub.log'), 'a');
      spawn(process.execPath, [path.join(__dirname, 'start.js')], { cwd: __dirname, detached: true, stdio: ['ignore', log, log] }).unref();
    }
    io.close();
    process.exit(SUPERVISED ? RESTART_CODE : 0);
  }, 200);
});

// Lets start.js notice if the server freezes.
if (process.send) setInterval(() => process.send('alive'), 5000);

// After a restart the old process may still hold the port for a moment, so retry briefly.
function listen(attempt = 0) {
  server.once('error', (e) => {
    if (e.code === 'EADDRINUSE' && attempt < 40) return setTimeout(() => listen(attempt + 1), 250);
    console.error(e.code === 'EADDRINUSE' ? `Port ${hubAtStart.port} is already in use by another program.` : e.message);
    process.exit(1);
  });
  server.listen(hubAtStart.port, hubAtStart.host, () => {
    server.removeAllListeners('error');
    console.log(`${hubAtStart.title || 'Web Execution Hub'} running at http://localhost:${hubAtStart.port}`);
    for (const p of hubAtStart.projects) console.log(`  ${p.error ? '!' : '✓'} ${p.name}${p.error ? ` — ${p.error}` : ''}`);
  });
}
listen();
