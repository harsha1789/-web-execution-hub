# Web Execution Hub

One localhost dashboard that runs every web automation project from its own tab, streams the run live,
and keeps results and reports. Pair it with the mobile control panel (`AI_App_Automation_Dashboard`)
for the mobile side; the hub links to it from the header.

| Dashboard | Repo | Address |
| --- | --- | --- |
| Web execution | this folder | http://localhost:4500 |
| Mobile execution | `AI_App_Automation_Dashboard` | http://localhost:4000 |

## Start it

```
cd web-execution-hub
npm install          # first time only
npm start
```

Open **http://localhost:4500**. The console lists every project with ✓ (ready) or ! (needs setup, with the reason).

`npm start` keeps the hub running: it restarts the server automatically if it crashes or stops responding
(it gives up after 5 crashes in a minute). If the dashboard misbehaves, use **Restart dashboard** in the
header; it stops any run in progress and reloads the page when the server is back.

## Add your projects

Copy `hub.config.example.json` to `hub.config.json`, then edit it. Each project needs:

| Key | Meaning |
| --- | --- |
| `id` | Short id used in the address bar (`#web-suite`) |
| `name` | Tab name. For client demos, use neutral names ("Sportsbook regression") rather than client names |
| `tagline` | One line on what the suite covers, shown under the name |
| `path` | Local checkout of the repo, e.g. `C:/Automation/my-playwright-project` |
| `kind` | Leave out for a test suite. `"link"` with a `url` embeds a separate tool (e.g. Visual Testing) |

Each repo then needs a `dashboard.config.json` in its root. If it doesn't have one, copy
`templates/dashboard.config.template.json` into the repo and adjust:

- `inputs`: dropdowns shown in the tab (region, environment, suite). Their values fill `{placeholders}` below.
- `discovery`: where the tests are. `grouping: "directory"` makes each folder one selectable test;
  `"file"` makes each spec file one. `pathMappings` translates an
  input into a folder name (for example `regression` to `modules`).
- `execution`: the command and arguments. `{scriptPaths}` becomes the selected tests.
- `reporting`: `resultsFile` is the Playwright JSON report the run writes (results and failures come
  from it; without it the hub falls back to the console summary). `htmlReportDir` is archived per run.
  An optional `artifacts.allure` block generates and links an Allure report.

Edits to either file apply on the next page refresh. No restart needed.

## How runs work

- **Run tests** with nothing ticked runs every test found for the chosen options (for example, smoke for ZA only).
- Different projects can run at the same time; one project runs one job at a time.
- Each run's HTML (and Allure) report is copied to `data/reports/<project>/<runId>/`, so older reports
  stay viewable after the next run overwrites the repo's own report folder. History is in `data/history.json`
  (last 50 runs per project).
- Runs use this machine's browsers, network and credentials, exactly as running the command by hand
  would. Geo-restricted sites need this machine to be in-region or on the regional VPN.

## Safety

The hub only listens on `127.0.0.1`. To show it on another screen on the same network, set
`"host": "0.0.0.0"` and be aware that anyone who can reach the port can start runs.
Only tests the hub discovered and option values listed in a repo's config are accepted, because
commands run through the shell.
