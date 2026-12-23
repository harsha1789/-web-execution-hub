'use strict';

const path = require('path');
const fs = require('fs');
const express = require('express');
const { collect } = require('./lib/aggregate');
const { startEmbedProxy } = require('./lib/embed-proxy');

const CONFIG_FILE = process.env.COMMAND_CENTER_CONFIG || path.join(__dirname, 'config', 'command-center.json');

/** Read on every refresh so config edits apply without a restart. Relative paths resolve from the config file. */
function loadConfig() {
  const config = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
  const dir = path.dirname(CONFIG_FILE);
  for (const mod of config.modules || []) {
    for (const s of mod.sources || []) {
      for (const key of ['historyFile', 'root', 'runsDir', 'resultsDir']) {
        if (s[key]) s[key] = path.resolve(dir, s[key]);
      }
    }
  }
  config.thresholds = { healthy: 95, atRisk: 80, staleDays: 7, ...(config.thresholds || {}) };
  config.refreshSeconds = Math.max(10, Number(config.refreshSeconds) || 30);
  return config;
}

const boot = loadConfig();
const PORT = Number(process.env.PORT) || boot.port || 4600;
const HOST = process.env.HOST || boot.host || '127.0.0.1';

// One collection at a time; callers within the refresh window share the cached snapshot.
let cache = { data: null, at: 0, pending: null };
function snapshot(force) {
  const config = loadConfig();
  const fresh = cache.data && Date.now() - cache.at < (config.refreshSeconds * 1000) / 2;
  if (!force && fresh) return Promise.resolve(cache.data);
  if (cache.pending) return cache.pending;
  cache.pending = collect(config)
    .then(addConsoles(config))
    .then((data) => {
      cache = { data, at: Date.now(), pending: null };
      return data;
    })
    .catch((e) => {
      cache.pending = null;
      throw e;
    });
  return cache.pending;
}

/** "localhost" and "127.0.0.1" are the same machine; compare host:port only. */
function sameOrigin(a, b) {
  const norm = (u) => `${u.hostname === 'localhost' ? '127.0.0.1' : u.hostname}:${u.port || (u.protocol === 'https:' ? 443 : 80)}`;
  return norm(a) === norm(b);
}

/**
 * Where each module's execution console is embedded from (through an embed proxy when one is
 * configured for its origin, so the tool's own header is hidden) and whether it is up right now.
 */
function addConsoles(config) {
  return async (data) => {
    await Promise.all(data.modules.map(async (m) => {
      const mod = (config.modules || []).find((x) => x.id === m.id) || {};
      if (!mod.consoleUrl) { m.console = null; return; }
      let url;
      try { url = new URL(mod.consoleUrl); } catch { m.console = null; return; }
      const proxy = (config.embedProxies || []).find((p) => { try { return sameOrigin(new URL(p.target), url); } catch { return false; } });
      const embedUrl = proxy ? `http://localhost:${proxy.port}${url.pathname}${url.search}${url.hash}` : mod.consoleUrl;
      let reachable = false;
      try {
        await fetch(`${url.origin}/`, { signal: AbortSignal.timeout(1500) });
        reachable = true;
      } catch { reachable = false; }
      m.console = { url: mod.consoleUrl, embedUrl, reachable, startHint: mod.consoleStartHint || null };
    }));
    return data;
  };
}

for (const p of boot.embedProxies || []) startEmbedProxy(p, HOST);

const app = express();
app.disable('x-powered-by');

app.get('/api/overview', async (req, res) => {
  try {
    res.set('Cache-Control', 'no-store');
    res.json(await snapshot(req.query.refresh === '1'));
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.use(express.static(path.join(__dirname, 'public')));

app.listen(PORT, HOST, () => {
  console.log(`Quality Command Center running at http://localhost:${PORT}`);
  snapshot(true)
    .then((d) => {
      for (const m of d.modules) {
        const last = m.lastRun ? `${m.lastRun.passRate ?? '—'}% (${m.runs.length} runs)` : 'no runs';
        const note = m.connection.ok ? '' : ` — ${m.connection.problems.join('; ')}`;
        console.log(`  ${m.health.padEnd(12)} ${m.name}: ${last}${note}`);
      }
    })
    .catch((e) => console.error(`First collection failed: ${e.message}`));
});
