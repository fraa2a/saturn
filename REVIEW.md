# Reviewing a change in Saturn

[AGENTS.md](AGENTS.md) holds the rules of the repository. Give each finding as a file and line, with the input or state that goes wrong and what happens then.

## What fails a review

- The change does not do what the task asked, or only does it on one path: an entry point, provider adapter, client or connection mode that needed it was left out.
- Data loss or corruption: saved events, settings or database rows that no longer load, or a write to `~/.saturn/userdata` or `~/.t3/userdata` from development or test code.
- A security boundary gets weaker: a protected RPC method missing from `CLIENT_GUARDED_RPC_SCOPES`, a check that only the UI enforces, or a secret in code or logs. See [SECURITY.md](SECURITY.md).
- Saturn stops being separate from T3 Code: a shared app id, install folder, command or data folder, or a download or update that now comes from `pingdotgg/t3code`.
- Performance: noticeably more data over the websocket, or an animation that repaints continuously.
- A new test that does not meet the bar in [15_testing.md](docs/internals/15_testing.md), or a test skipped, deleted or loosened to get a pass.

## What CI already covers

Do not report these: formatting, lint and Effect rules, types, translation catalogs, and the unit tests of the server, desktop, web app, packages and scripts, on Linux.

CI does not run the web browser tests, anything on Windows or macOS, evals or real providers, and it does not type check or test the mobile apps and the marketing site. A change that depends on one of these needs its own proof in the task.
