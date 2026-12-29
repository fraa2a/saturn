# Saturn

Saturn is a GUI for coding agents: a Node WebSocket server wraps provider CLIs and serves web, desktop and mobile clients. It is a fork of T3 Code, maintained on its own at `fraa2a/saturn`.

## Saturn and T3 Code

- Text that people or models read says Saturn. Internal identifiers keep their T3 names (the `t3` package, `@t3tools/*`, `T3CODE_*` variables, `t3_*` tools), because code, saved data and changes taken from upstream depend on them.
- Issues, pull requests and patches stay in `fraa2a/saturn`, and downloads and updates come from its releases. Pointing them at `pingdotgg/t3code` would ship or install T3 Code instead.
- Saturn and T3 Code install side by side. Keep app ids, install folders, commands and data folders distinct, or installing one removes the other.
- Web, desktop and `apps/mobile` (shipped as an unsigned iOS IPA) are what this fork changes. `apps/mobile-nitro` and the marketing site are left as they are, and CI does not type check or test any mobile app or the site.

## Ways to damage the machine you work on

- `~/.saturn/userdata` is the live Saturn database, probably serving the session you run in, and `~/.t3/userdata` belongs to T3 Code. Copying from them is fine. Never start a server against them, open them read-write or clean them up.
- Never kill processes by name, path or pattern. Your own agent process carries this worktree's path in its arguments, and other sessions run dev servers on the same machine. Stop only what you started, by its task or process id.
- Never set `VITE_HTTP_URL` or `VITE_WS_URL` for development. Dev is single-origin and Vite proxies the server, so these bake localhost into the bundle and every remote browser breaks.
- Cap the time and memory of ad hoc scripts that build or replay data in a loop. Filling RAM gets other sessions killed too.

## Dev servers and test data

Setup, ports and seeding are in [00_development.md](docs/operations/00_development.md).

- While `.t3/setup-running` names a live process, wait: a second install in the same worktree corrupts the first. Without any `.t3/setup-*` marker, run `vp i` yourself.
- Start dev servers and builds from your own shell so they end with your session, and stop them with your harness's stop: `vp` does not forward SIGTERM to its child processes.
- A linked worktree keeps its dev state in its own `.t3/`. Copy test data in, never symlink it, and copy `statev2.sqlite`, not `state.sqlite`.
- With `vp run dev --share`, give the user the whole `pairingUrl`. Do not open it: the pairing link works once.

## Verifying

- `vp test run <files>` runs tests. `vp run check <paths>` runs format, lint, types and the Effect rules. Plain `vp lint` and `vp check` fail on an unknown `effecttsgo` plugin, because only that script loads the Effect build of Oxlint. Without paths it needs about 12 GB of RAM, so name them.
- Before pushing, run `vp run check:changed`. CI runs the full suites, so run them locally only when asked.
- Show that the change works by running it. A new test stays only if it meets the bar in [15_testing.md](docs/internals/15_testing.md), which also covers waiting for async work without sleeps.
- Check visible changes in a real client (skills `test-t3-app` and `test-t3-mobile`), with the free `Replay (dev)` provider unless the change depends on a real one. Only the primary agent starts dev servers, so subagents do not compete for them.
- Before changing text that models read (agent instructions, MCP tool descriptions and schemas, title prompts), read [evals/README.md](evals/README.md) and run what it names: wording changes model behavior in ways no unit test shows. Evals spend the user's model quota, so pick the smallest set that covers the change.

## Before calling a change done

The most common defect here is a change that works on the path you tried and is missing elsewhere.

- Entry points: chat view, Settings, command palette and keybindings.
- Logic without rendering goes in `packages/client-runtime`, so clients do not keep copies that drift.
- Wire changes go in `packages/contracts`.
- Each provider adapter needs a decision, even if it is "not supported".
- What a user can do, an agent can do: a new field on a user command also reaches the matching MCP tool.
- Every way in has a way out and a way to see it.
- It works locally, over a relay or tunnel, and with several devices and environments, because people drive Saturn remotely.
- User-facing copy is translated: `vp run i18n:generate`, then `vp run i18n:check`. See [14_i18n.md](docs/internals/14_i18n.md).
- Keep what is sent over the websocket and what repaints continuously small: both have caused regressions. No continuously repainting animations.

## Pull requests

- Open one only when asked. Use a Conventional Commit title and say the problem, the fix and how it was verified.
- UI changes come with before and after images. Upload them to GitHub rather than committing them.

## Documentation

Most changes need none, because the code says it. `docs/internals/` holds decisions and their reasons, constraints across components and traps that are hard to find in the source. Do not list fields, constants or control flow there, since they drift; when a decision changes, rewrite the text instead of appending to it. `docs/user/` describes how to get tasks done in the shipped product. `docs/operations/` holds maintainer runbooks. Plans and scratch files are not committed.

## Read before changing

`.repos/` holds vendored references: read them, never edit or import them.

| Area                                        | Read first                                                                                                                                                                                        |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Terms (environment, thread, turn and so on) | [00_glossary.md](docs/internals/00_glossary.md)                                                                                                                                                   |
| Architecture and orchestration              | [01_architecture.md](docs/internals/01_architecture.md)                                                                                                                                           |
| Server Effect services and errors           | [02_effect-services.md](docs/internals/02_effect-services.md), `.repos/effect/LLMS.md`                                                                                                            |
| Providers and ACP                           | [03_providers.md](docs/internals/03_providers.md)                                                                                                                                                 |
| Auth, MCP, guest links, assets, security    | [04_environment-auth.md](docs/internals/04_environment-auth.md), [SECURITY.md](SECURITY.md)                                                                                                       |
| Remote routes, peer links, previews         | [05_remote.md](docs/internals/05_remote.md), [06_t3-connect.md](docs/internals/06_t3-connect.md)                                                                                                  |
| Server updates and crash recovery           | [07_server-updates.md](docs/internals/07_server-updates.md)                                                                                                                                       |
| Telemetry                                   | [08_product-analytics.md](docs/internals/08_product-analytics.md)                                                                                                                                 |
| Client connection and sync                  | [09_connection-runtime.md](docs/internals/09_connection-runtime.md)                                                                                                                               |
| Web UI, styles and React Compiler           | [10_web-ui.md](docs/internals/10_web-ui.md)                                                                                                                                                       |
| Mobile layout, navigation and development   | [11_mobile-layout.md](docs/internals/11_mobile-layout.md), [12_mobile-navigation.md](docs/internals/12_mobile-navigation.md), [13_mobile-development.md](docs/internals/13_mobile-development.md) |
| Translations and UI copy                    | [14_i18n.md](docs/internals/14_i18n.md)                                                                                                                                                           |
| Tests                                       | [15_testing.md](docs/internals/15_testing.md)                                                                                                                                                     |
| Performance budgets                         | [16_performance-regressions.md](docs/internals/16_performance-regressions.md)                                                                                                                     |
| Repo and package scripts                    | [17_scripts.md](docs/internals/17_scripts.md)                                                                                                                                                     |
| Client parity                               | [18_client-parity.md](docs/internals/18_client-parity.md)                                                                                                                                         |
