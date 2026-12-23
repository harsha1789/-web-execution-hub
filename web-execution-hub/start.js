'use strict';

// Keeps the hub running: restarts server.js when it is restarted from the dashboard,
// when it crashes, or when it stops responding.

const { spawn } = require('child_process');
const path = require('path');

const RESTART_CODE = 75;            // server.js exits with this when asked to restart
const HEARTBEAT_TIMEOUT_MS = 30000; // no heartbeat for this long means the server is frozen
const MAX_CRASHES = 5;              // give up after this many crashes...
const CRASH_WINDOW_MS = 60000;      // ...within this window

let child = null;
let quitting = false;
let lastBeat = Date.now();
const crashes = [];

function run() {
  lastBeat = Date.now();
  child = spawn(process.execPath, [path.join(__dirname, 'server.js')], {
    cwd: __dirname,
    stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
    env: { ...process.env, HUB_SUPERVISED: '1' },
  });
  child.on('message', (m) => { if (m === 'alive') lastBeat = Date.now(); });
  child.on('exit', (code, signal) => {
    child = null;
    if (quitting) return process.exit(0);
    if (code === RESTART_CODE) {
      console.log('\n↻ Restarting the hub…');
      return run();
    }
    const now = Date.now();
    crashes.push(now);
    while (crashes.length && now - crashes[0] > CRASH_WINDOW_MS) crashes.shift();
    if (crashes.length >= MAX_CRASHES) {
      console.error(`\n! The hub stopped ${MAX_CRASHES} times in a minute, so it will not be restarted again. Fix the error above, then run npm start.`);
      return process.exit(1);
    }
    console.error(`\n! The hub stopped (${signal || `exit code ${code}`}). Restarting in 2 seconds…`);
    setTimeout(run, 2000);
  });
}

setInterval(() => {
  if (child && Date.now() - lastBeat > HEARTBEAT_TIMEOUT_MS) {
    console.error('\n! The hub stopped responding. Restarting it…');
    lastBeat = Date.now();
    child.kill('SIGKILL');
  }
}, 5000);

for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(sig, () => {
    quitting = true;
    if (child) child.kill('SIGTERM');
    else process.exit(0);
  });
}

run();
