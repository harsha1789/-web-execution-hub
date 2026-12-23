'use strict';

const fs = require('fs');
const path = require('path');
const { fill, valuesFor } = require('./config');

/** "**\/*.spec.ts" -> ".spec.ts" */
function suffixOf(pattern) {
  const p = pattern || '.spec.ts';
  const star = p.lastIndexOf('*');
  return star >= 0 ? p.slice(star + 1) : p;
}

function walk(dir, suffix, base, found) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, suffix, base, found);
    else if (entry.name.endsWith(suffix)) found.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return found;
}

/**
 * Lists the runnable scripts for the chosen inputs.
 * grouping "directory": each folder under lookupPath that holds spec files is one script.
 * grouping "file" (default): each spec file is one script, named by its path without the suffix.
 */
function discover(project, inputs) {
  const config = project.config;
  const discovery = config.discovery || {};
  const { mapped } = valuesFor(config, inputs, '');
  const root = path.join(project.path, fill(discovery.lookupPath || 'tests', mapped));
  if (!fs.existsSync(root)) return [];
  const suffix = suffixOf(discovery.filePattern);
  const files = walk(root, suffix, root, []);
  if (discovery.grouping === 'directory') {
    return [...new Set(files.filter((f) => f.includes('/')).map((f) => f.split('/')[0]))].sort();
  }
  return files.map((f) => f.slice(0, -suffix.length)).sort();
}

module.exports = { discover };
