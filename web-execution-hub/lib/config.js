'use strict';

const fs = require('fs');
const path = require('path');

const HUB_FILE = process.env.HUB_CONFIG || path.join(__dirname, '..', 'hub.config.json');

/** Fills {name} placeholders. Unknown names are left as they are. */
function fill(template, values) {
  return String(template).replace(/\{(\w+)\}/g, (m, key) => (values[key] !== undefined ? String(values[key]) : m));
}

/** Options may be plain strings or {label, value}. */
function normalizeInputs(config) {
  return (config.inputs || []).map((input) => {
    const options = (input.options || []).map((o) =>
      typeof o === 'object' ? { label: o.label ?? String(o.value), value: String(o.value) } : { label: String(o), value: String(o) }
    );
    const fallback = options.length ? options[0].value : '';
    return {
      id: input.id,
      label: input.label || input.id,
      type: input.type || (options.length ? 'select' : 'text'),
      options,
      default: input.default !== undefined ? String(input.default) : fallback,
    };
  });
}

/**
 * Checks chosen inputs against the project's declared options. Commands run through a shell,
 * so only values the project's own config lists (or plain, safe text) are let through.
 */
function resolveInputs(config, given = {}) {
  const resolved = {};
  for (const input of normalizeInputs(config)) {
    const value = given[input.id] !== undefined && given[input.id] !== '' ? String(given[input.id]) : input.default;
    if (input.options.length && !input.options.some((o) => o.value === value)) {
      throw httpError(400, `"${value}" is not a valid ${input.label}.`);
    }
    if (!input.options.length && !/^[\w.\-:/@]*$/.test(value)) {
      throw httpError(400, `${input.label} can only contain letters, digits and . - _ : / @`);
    }
    resolved[input.id] = value;
  }
  return resolved;
}

/** Raw values feed environment variables; mapped values (discovery.pathMappings applied) feed paths and args. */
function valuesFor(config, inputs, runId) {
  const raw = { ...inputs, runId };
  const mapped = { ...raw };
  for (const [key, mapping] of Object.entries((config.discovery && config.discovery.pathMappings) || {})) {
    if (mapping && mapping[raw[key]] !== undefined) mapped[key] = mapping[raw[key]];
  }
  return { raw, mapped };
}

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function loadProject(entry) {
  const project = { ...entry, kind: entry.kind || 'suite' };
  if (!project.id || !/^[a-z0-9-]+$/i.test(project.id)) {
    project.error = 'Each project needs an id made of letters, digits and dashes.';
    return project;
  }
  if (project.kind !== 'suite') return project;

  project.path = path.resolve(entry.path || '');
  if (!fs.existsSync(project.path)) {
    project.error = `Folder not found: ${project.path}. Set "path" for this project in hub.config.json.`;
    return project;
  }
  const configPath = entry.configFile ? path.resolve(project.path, entry.configFile) : path.join(project.path, 'dashboard.config.json');
  if (!fs.existsSync(configPath)) {
    project.error = `No dashboard.config.json in ${project.path}. Copy templates/dashboard.config.template.json into the repo and adjust it.`;
    return project;
  }
  try {
    project.config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  } catch (e) {
    project.error = `dashboard.config.json could not be read: ${e.message}`;
  }
  return project;
}

/** Read fresh on every call, so edits to hub.config.json or a repo's config apply without a restart. */
function loadHub() {
  const hub = JSON.parse(fs.readFileSync(HUB_FILE, 'utf8'));
  hub.port = Number(process.env.PORT) || hub.port || 4500;
  hub.host = process.env.HOST || hub.host || '127.0.0.1';
  hub.projects = (hub.projects || []).map(loadProject);
  return hub;
}

function getProject(id) {
  const project = loadHub().projects.find((p) => p.id === id);
  if (!project) throw httpError(404, `No project with id "${id}".`);
  return project;
}

module.exports = { fill, normalizeInputs, resolveInputs, valuesFor, loadHub, getProject, httpError };
