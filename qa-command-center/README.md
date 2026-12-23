# Quality Command Center

An executive dashboard that shows, on one page, the status of every automation module: release
readiness, the overall pass rate, health per module, trend, open failures and recent executions.
It answers "can we ship, and if not, what is broken?" for managers, clients, manual QA and
engineers alike.

It is **read-only**. It never changes a project folder: it reads each tool's own result files or
asks its running dashboard over HTTP.

Tests are run without leaving the page: every module has a **Run tests** tab that embeds that
module's own execution console (the hub, the slot dashboard, the mobile control panel, the visual
testing UI). New results appear on the **Results** tab and the overview within 30 seconds. An
embedded console stays loaded while you move around the dashboard, so a run in progress keeps
streaming.

## Start it

```
cd qa-command-center
npm install      # first time only
npm start
```

Open **http://localhost:4600**.

## What the page shows

| Area | Meaning |
| --- | --- |
| Release readiness | **Ready** when every reporting module is at or above the healthy threshold; **At risk** when a module is between the thresholds or has not run recently; **Not ready** when any module is below the at-risk threshold. The reasons are listed. |
| Overall pass rate | Passed ÷ executed tests across the latest run of each module. Flaky tests (passed on retry) count as passed; skipped and pending do not count. |
| Module health | One card per module: latest pass rate, change against the previous run, pass/fail split, trend sparkline, scope and freshness. |
| Pass-rate trend | All runs of all modules per day, last 14 days, against the healthy target. |
| Open failures | Every failed test in the latest run of each module, with its error. |
| Module page | Latest run KPIs, pass rate by run, breakdown (spec file, check, viewport), failures, full run history with report links. Select any history row to inspect that run. |

Runs in which nothing executed (everything skipped, aborted at start) are ignored.

## Configure it for a client

Copy `config/command-center.example.json` to `config/command-center.json`, then edit it. Changes apply on the next refresh, except `port`, `host` and `embedProxies`, which need a restart.

- `branding`: title, subtitle and organisation shown in the header.
- `thresholds`: `healthy` (default 95) and `atRisk` (default 80) pass-rate limits, and `staleDays`
  after which a module counts as not recently run.
- `embedProxies`: serves a tool on another port with its own header hidden, so it embeds cleanly.
  The default relays the Web Execution Hub (4500) on port 4601 and hides its header and tabs; the
  hub itself is not modified. Any module whose `consoleUrl` points at a proxied tool is embedded
  through the proxy automatically.
- Per module: `consoleUrl` (the page shown in its **Run tests** tab) and `consoleStartHint` (shown
  when that console is not running).
- `modules`: one entry per module, each with one or more `sources`. Relative paths are resolved from
  the `config` folder.

### Source types

| `type` | Reads | Keys |
| --- | --- | --- |
| `hub` | Runs started from the Web Execution Hub (its `data/history.json`), plus whether one is running now | `historyFile`, `hubUrl`, `projectId` |
| `playwright-json` | Playwright JSON reports the repo writes itself (terminal or CI runs) | `root`, `pattern` (`*` wildcards per folder), optional `labelFromPath` regex for a scope label such as the region |
| `melon` | Slot game sweeps and single runs from the slot dashboard API, falling back to its run folder when it is offline | `url`, `runsDir` |
| `visual` | Visual-regression reports (one JSON per run) | `resultsDir`, `uiUrl` |
| `mobile-panel` | Reports listed by the mobile control panel, per app | `url` |

A module can have several sources; a run seen by two of them (for example a hub run and the
report file it wrote) is shown once. Adding a new kind of tool means adding one file under
`lib/adapters/` that returns runs in the shape built by `makeRun` in `lib/util.js`.

## Notes

- Listens on `127.0.0.1` only. Set `"host": "0.0.0.0"` to show it on another screen on the same
  network; it has no login, so only do that on a trusted network.
- A source that is unavailable never breaks the page: its module shows **Not connected** with the
  reason, and the rest of the page still loads.
