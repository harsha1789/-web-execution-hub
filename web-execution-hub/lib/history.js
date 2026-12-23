'use strict';

const fs = require('fs');
const path = require('path');

const FILE = path.join(__dirname, '..', 'data', 'history.json');
const KEEP_PER_PROJECT = 50;

function read() {
  try {
    return JSON.parse(fs.readFileSync(FILE, 'utf8'));
  } catch {
    return { runs: [] };
  }
}

function add(run) {
  const data = read();
  data.runs.unshift(run);
  const counts = {};
  data.runs = data.runs.filter((r) => (counts[r.projectId] = (counts[r.projectId] || 0) + 1) <= KEEP_PER_PROJECT);
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify(data, null, 2));
}

function update(runId, patch) {
  const data = read();
  const run = data.runs.find((r) => r.runId === runId);
  if (!run) return;
  Object.assign(run, patch);
  fs.writeFileSync(FILE, JSON.stringify(data, null, 2));
}

function forProject(projectId) {
  return read().runs.filter((r) => r.projectId === projectId);
}

function latest(projectId) {
  return forProject(projectId)[0] || null;
}

function all() {
  return read().runs;
}

module.exports = { add, update, forProject, latest, all };
