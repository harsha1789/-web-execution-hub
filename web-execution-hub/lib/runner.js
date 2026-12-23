'use strict';

const { spawn, exec } = require('child_process');
const { EventEmitter } = require('events');
const fs = require('fs');
const path = require('path');

const { fill, valuesFor, httpError } = require('./config');
const { discover } = require('./discovery');
const { parsePlaywrightJson, parseSummaryFromLog, classifyLine } = require('./results');
const history = require('./history');

const REPORTS_DIR = path.join(__dirname, '..', 'data', 'reports');
const MAX_LINES = 3000;
const IS_WIN = process.platform === 'win32';

function quote(arg) {
  return /[\s"&|<>^]/.test(arg) ? `"${arg.replace(/"/g, '\\"')}"` : arg;
}

/**
 * Runs suites as child processes, one at a time per project. Different projects can run side by
 * side; the same project cannot, because two runs would overwrite each other's reports.
 */
class Runner extends EventEmitter {
  constructor() {
    super();
    this.jobs = new Map(); // projectId -> job
    this.logs = new Map(); // projectId -> recent lines, kept for browsers that connect mid-run
  }

  status(projectId) {
    const job = this.jobs.get(projectId);
    return {
      running: Boolean(job),
      run: job ? job.meta : null,
      live: job ? job.live : null,
      log: this.logs.get(projectId) || [],
    };
  }

  runningIds() {
    return [...this.jobs.keys()];
  }

  start(project, inputs, scripts) {
    if (project.error) throw httpError(400, project.error);
    if (this.jobs.has(project.id)) throw httpError(409, 'This project is already running. Stop it or wait for it to finish.');

    const config = project.config;
    const execution = config.execution || {};
    const reporting = config.reporting || {};

    // Script names reach a shell, so only names the hub itself discovered are accepted.
    const discovered = discover(project, inputs);
    const available = new Set(discovered);
    for (const s of scripts) if (!available.has(s)) throw httpError(400, `"${s}" is not a test in this project for the chosen options.`);
    const runAll = scripts.length === 0;
    if (runAll && !discovered.length) throw httpError(400, 'No tests were found for these options.');

    const runId = Date.now().toString();
    const { raw, mapped } = valuesFor(config, inputs, runId);
    // "Run all" still means all tests for the chosen options (e.g. smoke only), not everything the
    // Playwright config can see. If that list would overflow the Windows command line, pass the
    // folder that holds them instead.
    let scriptPaths = (runAll ? discovered : scripts).map((s) => fill(execution.scriptPathPattern || '{script}', { ...mapped, script: s }));
    if (scriptPaths.join(' ').length > 6000) {
      scriptPaths = [fill((config.discovery && config.discovery.lookupPath) || 'tests', mapped)];
    }

    const allure = reporting.artifacts && reporting.artifacts.allure;
    if (allure && allure.enabled && allure.cleanBeforeRun && allure.rawDir) {
      fs.rmSync(path.join(project.path, fill(allure.rawDir, mapped)), { recursive: true, force: true });
    }
    const resultsFile = reporting.resultsFile ? path.join(project.path, fill(reporting.resultsFile, mapped)) : null;
    if (resultsFile) fs.rmSync(resultsFile, { force: true });

    const args = [];
    for (const a of execution.args || []) {
      if (a === '{scriptPaths}') args.push(...scriptPaths);
      else args.push(fill(a, mapped));
    }
    const [cmd, ...cmdArgs] = (execution.command || 'npx playwright test').trim().split(/\s+/);
    const fullArgs = [...cmdArgs, ...args];
    const env = { ...process.env, FORCE_COLOR: '0' };
    for (const [k, v] of Object.entries(execution.env || {})) env[k] = fill(v, raw);

    const meta = {
      runId,
      projectId: project.id,
      projectName: project.name,
      inputs,
      scripts: runAll ? [`All ${discovered.length} tests`] : scripts,
      command: [cmd, ...fullArgs].join(' '),
      startedAt: new Date().toISOString(),
    };

    const child = spawn(cmd, fullArgs.map(quote), { cwd: project.path, env, shell: true, detached: !IS_WIN });
    const job = { child, meta, lines: [], live: { passed: 0, failed: 0, skipped: 0 }, stopped: false };
    this.jobs.set(project.id, job);
    this.logs.set(project.id, []);
    this.emit('start', meta);
    this.#log(project.id, 'meta', `$ ${meta.command}`);

    const pipe = (stream, name) => {
      let partial = '';
      stream.on('data', (chunk) => {
        const text = partial + chunk.toString();
        const parts = text.split(/\r?\n/);
        partial = parts.pop();
        for (const line of parts) this.#line(project.id, name, line);
      });
      stream.on('end', () => partial && this.#line(project.id, name, partial));
    };
    pipe(child.stdout, 'out');
    pipe(child.stderr, 'err');

    let finished = false;
    const finish = (code) => {
      if (finished) return;
      finished = true;
      // Give the reporters a moment to flush their files (Windows in particular).
      setTimeout(() => this.#complete(project, job, code, { mapped, resultsFile, reporting }), 1500);
    };
    child.on('close', finish);
    child.on('error', (e) => {
      this.#log(project.id, 'err', `Could not start the run: ${e.message}`);
      finish(1);
    });

    return meta;
  }

  stop(projectId) {
    const job = this.jobs.get(projectId);
    if (!job) throw httpError(400, 'Nothing is running for this project.');
    job.stopped = true;
    this.#log(projectId, 'meta', 'Stopping run…');
    if (IS_WIN) exec(`taskkill /pid ${job.child.pid} /T /F`);
    else {
      try { process.kill(-job.child.pid, 'SIGTERM'); } catch { job.child.kill('SIGTERM'); }
    }
  }

  #line(projectId, stream, line) {
    if (!line.trim()) return;
    const job = this.jobs.get(projectId);
    const kind = classifyLine(line);
    if (job && kind) {
      job.live[kind] += 1;
      this.emit('progress', { projectId, runId: job.meta.runId, live: job.live });
    }
    this.#log(projectId, stream, line);
  }

  #log(projectId, stream, line) {
    const buffer = this.logs.get(projectId) || [];
    buffer.push({ stream, line });
    if (buffer.length > MAX_LINES) buffer.splice(0, buffer.length - MAX_LINES);
    this.logs.set(projectId, buffer);
    if (this.jobs.has(projectId)) this.jobs.get(projectId).lines.push(line);
    this.emit('log', { projectId, stream, line });
  }

  #complete(project, job, code, { mapped, resultsFile, reporting }) {
    const { meta } = job;
    let results;
    try {
      results = resultsFile && fs.existsSync(resultsFile) ? parsePlaywrightJson(resultsFile) : parseSummaryFromLog(job.lines);
    } catch (e) {
      this.#log(project.id, 'err', `Results file could not be read (${e.message}); using the console summary instead.`);
      results = parseSummaryFromLog(job.lines);
    }

    const status = job.stopped ? 'Stopped' : code === 0 && results.failed === 0 ? 'Passed' : 'Failed';
    const finishedAt = new Date().toISOString();
    const runDir = path.join(REPORTS_DIR, project.id, meta.runId);

    let reportUrl = null;
    const htmlDir = path.join(project.path, fill(reporting.htmlReportDir || 'playwright-report', mapped));
    if (fs.existsSync(path.join(htmlDir, 'index.html'))) {
      try {
        fs.cpSync(htmlDir, path.join(runDir, 'html'), { recursive: true });
        reportUrl = `/reports/${project.id}/${meta.runId}/html/index.html`;
      } catch (e) {
        this.#log(project.id, 'err', `HTML report could not be archived: ${e.message}`);
      }
    }

    const run = {
      ...meta,
      finishedAt,
      durationMs: Date.parse(finishedAt) - Date.parse(meta.startedAt),
      exitCode: code,
      status,
      ...results,
      passRate: results.total ? Math.round((results.passed / results.total) * 100) : 0,
      reportUrl,
      allureUrl: null,
    };
    history.add(run);
    this.jobs.delete(project.id);
    this.#log(project.id, 'meta', `Run ${status.toLowerCase()}: ${results.passed} passed, ${results.failed} failed, ${results.skipped} skipped.`);
    this.emit('end', run);

    const allure = reporting.artifacts && reporting.artifacts.allure;
    if (allure && allure.enabled && allure.generateCommand && !job.stopped) {
      const reportDir = path.join(project.path, fill(allure.reportDir || 'allure-report', mapped));
      exec(fill(allure.generateCommand, mapped), { cwd: project.path }, (err) => {
        if (err || !fs.existsSync(path.join(reportDir, 'index.html'))) return;
        try {
          fs.cpSync(reportDir, path.join(runDir, 'allure'), { recursive: true });
          const allureUrl = `/reports/${project.id}/${meta.runId}/allure/index.html`;
          history.update(meta.runId, { allureUrl });
          this.emit('update', { projectId: project.id, runId: meta.runId, allureUrl });
        } catch { /* the HTML report is still there */ }
      });
    }
  }
}

module.exports = { Runner };
