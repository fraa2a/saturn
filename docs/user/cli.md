# CLI reference (`saturn`)

The `saturn` command runs and manages Saturn servers, background services, remote access, threads, workflows, and diagnostics. Run `saturn --help` or `saturn <command> --help` for full flags.

The desktop app includes `saturn`; see [Install Saturn](./install.md#command-line).

## Running and connecting

| Command                          | Description                                                                                                                      |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `saturn [path]` / `saturn start` | Start a foreground server and open the web app (optionally in a project directory).                                              |
| `saturn serve`                   | Start the server without opening a browser (`--lan`, `--tailscale-serve`, `--host`, `--port`, `--base-dir`).                     |
| `saturn app [path]`              | Open a directory as a project/thread in the running desktop app.                                                                 |
| `saturn up`                      | Interactive setup for remote access (T3 Connect and/or LAN) plus background service (`--connect`, `--lan`, `--no-lan`, `--yes`). |
| `saturn connect`                 | Manage T3 Connect (`saturn connect`, `--for <email>`, `request`, `status`, `login`, `logout`, `link`, `unlink`).                 |
| `saturn status`                  | Show how other devices can reach this host (`--json`).                                                                           |
| `saturn pair`                    | Generate a one-time pairing URL / QR code (`--tailscale`, `--scope <scope>`).                                                    |

## Background service and updates

| Command                   | Description                                                                                                                                         |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `saturn service`          | Manage the background service (`install`, `status`, `restart`, `uninstall`, `protect [--undo]`). See [Background service](./background-service.md). |
| `saturn update [version]` | Update `saturn` and the service (`--channel nightly`, `--allow-downgrade`, `--yes`).                                                                |
| `saturn install`          | Install this version as the `saturn` command. To install the background service, run `saturn service install`.                                      |
| `saturn uninstall`        | Remove the launcher, background service, and downloaded versions (keeps `~/.saturn/userdata` and `service.env`).                                    |

## Threads, projects, and workflows

| Command           | Description                                                                                                                                                                                                                                                 |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `saturn thread`   | Script threads on the host (`start`, `send`, `show`, `configure`, `settle`, `unsettle`, `list`; supports `--wait`, `--json`, `--worktree`, `--local`, `--provider`, `--model`, `--option`). See [Host scripts](./outside-agents.md#host-scripts-t3-thread). |
| `saturn project`  | Manage projects on the host (e.g. `saturn project add <path> --track <folder>`).                                                                                                                                                                            |
| `saturn workflow` | Start and steer durable workflows (`start`, `list`, `show`, `resume`, `cancel`, `questions`, `signal`, `withdraw`, `hooks`, `store`). See [Workflows](./workflows.md).                                                                                      |

## Environments, auth, themes, and policy

| Command              | Description                                                                                                                                                                               |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `saturn environment` | Name this environment on every device (`saturn environment name "Big Box"`, `--reset`), or link peer environments (`link <addr> --pairing-code <code> --access <mode>`, `--from <file>`). |
| `saturn auth`        | Manage pairing codes, sessions, and T3 Connect device approvals (`pairing create`, `session list/revoke/issue`, `connect-device list/approve/revoke`).                                    |
| `saturn theme`       | Manage server-published themes (`set <id>`, `clear`, `show`). See [Appearance](./appearance.md#environment-themes).                                                                       |
| `saturn policy`      | Validate, inspect, sign, and generate MDM/GPO templates for [managed policies](./managed-policy.md) (`check`, `show`, `settings`, `templates`, `sign`).                                   |

## Diagnostics and maintenance

| Command                | Description                                                                                                |
| ---------------------- | ---------------------------------------------------------------------------------------------------------- |
| `saturn doctor`        | Inspect database size and reclaim disk space (`--dry-run`, `--fix`); names a settings file it cannot read. |
| `saturn browser setup` | One-time Linux host setup (AppArmor sandbox profile, libraries, fonts) for the headless preview browser.   |
| `saturn browser open`  | Open a URL in the thread's built-in browser or the default browser; Linux terminals use it as `BROWSER`.   |
| `saturn trace summary` | Summarize local server trace latency and errors (`--since 30m`, `--limit 50`).                             |
| `saturn triage`        | Launch Claude Code, Codex, or Antigravity in your terminal with the T3 triage playbook.                    |
| `saturn feedback`      | Send or inspect agent feedback reports (`list [--json]`, `--kind`, `--subject`, `--expected`, `--actual`). |
