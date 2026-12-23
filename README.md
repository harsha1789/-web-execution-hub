# QA dashboards

Two dashboards for test automation. They work side by side, so keep both folders together.

| Folder | What it does | Address |
|---|---|---|
| [`web-execution-hub`](web-execution-hub/README.md) | Runs Playwright projects from one page, shows progress live and keeps the reports | http://localhost:4500 |
| [`qa-command-center`](qa-command-center/README.md) | Read-only summary for managers: pass rates, failures and release readiness | http://localhost:4600 |

## Setup after cloning

You need Node.js 18 or newer, and at least one Playwright project of your own to run. This repo has no tests in it.

**1. Install, and create your config files.** From the root of this repo:

```bash
(cd web-execution-hub && npm ci && cp hub.config.example.json hub.config.json)
(cd qa-command-center && npm ci && cp config/command-center.example.json config/command-center.json)
```

**2. Add your test project.** Replace `/path/to/your-playwright-project` in both config files with the full path of your
project. Keep the project `id` the same in both files.

**3. Tell the hub how to run it.** Copy `web-execution-hub/templates/dashboard.config.template.json` into the root of your test
project, name it `dashboard.config.json`, and adjust it. The [hub README](web-execution-hub/README.md) explains each setting.

**4. Start both,** each in its own terminal:

```bash
cd web-execution-hub && npm start
```
```bash
cd qa-command-center && npm start
```

## Files that are not in this repo

| Missing file or folder | What it is | Needed to run? | How to get it |
|---|---|---|---|
| `web-execution-hub/hub.config.json` | Your list of test projects | **Yes** | Copy `hub.config.example.json` (step 1) |
| `qa-command-center/config/command-center.json` | Which results to show | **Yes** | Copy `command-center.example.json` (step 1) |
| `dashboard.config.json` in each test project | How to run that project | **Yes** | Copy the template (step 3) |
| Your test projects and their logins | The tests themselves | **Yes** | From your own team |
| `web-execution-hub/data/` contents | Run history and reports | No | Created when you run tests |
| `node_modules/` | Installed packages | **Yes** | `npm ci` (step 1) |

**Never commit `web-execution-hub/data/`.** Test reports can contain logins and screenshots. `.gitignore` already covers it.

## Troubleshooting

- **`ENOENT ... hub.config.json` or `command-center.json`**: do step 1.
- **"Folder not found" on a project tab**: the `path` in `hub.config.json` is wrong.
- **"No dashboard.config.json"**: do step 3.
- **"No runs yet" in the command center**: run that project's tests once.
- **"Not connected" in the command center**: it can't reach the results. Check the paths in `command-center.json`, and that the tool is running.
- **Port already in use**: change `port` in that dashboard's config. If you change the hub's port, update 4500 in `command-center.json` too. The command center also uses port 4601.
