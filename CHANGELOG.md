# Changelog

What changes in Saturn. Versions follow [Semantic Versioning](https://semver.org) and are Saturn's own. Pi's changes are in [its changelog](packages/coding-agent/CHANGELOG.md).

## [Unreleased]

## [1.12.0] - 2026-12-26

Built on Pi 1.12.0.

### Added

- Saturn has its own version number, apart from Pi's. The header and the app's settings show both.

### Security

- A web page made of many HTML comments could freeze Saturn when the model read it.

## [1.11.0-6] - 2026-12-26

Built on Pi 1.11.0.

### Added

- An app for Windows, installed and removed together with the `saturn` command.
- A look of its own: a ring under the editor fills with the context window in use, a moon turns around the planet while the agent works, and a night sky surrounds the header and the editor.

### Changed

- `/agentmesh` no longer opens a terminal for the orchestrator: Saturn starts a clean session on the prompt, with the same model or the one you name (`/agentmesh --model <model> <request>`). The earlier session stays in `/resume`.
- Skills are invoked with `$name` instead of `/skill:name`, several in a row if you like, and are no longer in the slash menu. RPC `get_commands` and `pi.getCommands()` report a skill's bare `name`, with `source: "skill"`.
- For plugins: `CombinedAutocompleteProvider` completes `$name` from a list of items and no longer matches `skill:` names, and `PREFERRED_PROVIDER_IDS` no longer holds Radius.
- Radius is listed like any other provider in `/login`.

## [1.11.0-5] - 2026-12-25

### Changed

- Routine lines of a log that the model reads whole are counted instead of sent. Errors, warnings and rare lines stay.

## [1.11.0-4] - 2026-12-25

### Fixed

- Editors flagged the agents panel key `app.agents.interrupt`, which the settings schema lacked.

## [1.11.0-3] - 2026-12-25

### Fixed

- `saturn -p "/agentmesh ..."`, and any plugin command that sends a message, ended before the model answered.

## [1.11.0-2] - 2026-12-25

### Added

- Results of commands, pages, JSON and Claude Code's tools are shortened before the model reads them. The original stays in a file. See [output compression](docs/saturn/compression.md).
- After three sessions Saturn knows which commands work in a repository, and leaves out plugin tools it does not use. `/facts` and `/tools` show and change this. See [learning from sessions](docs/saturn/experience.md).
- The third identical failure in a prompt becomes a short note.
- A logo in braille dots, in the header and on the sign-in page.

### Fixed

- `codemode`, and so MCP tools, failed with `Cannot find module quickjs-wasi/quickjs.wasm`.
- `/agents` showed "No runs yet" for a moment while connecting.

## [1.11.0-1] - 2026-12-25

First installable version of Saturn, built on Pi 1.11.0.

### Added

- The `saturn` command, with its own home folder, look and themes. The first start offers to copy settings, plugins and sessions from Pi, whose plugins, skills and packages work without changes.
- Claude's models in the normal model list, answered by your own installed and signed in Claude Code.
- `/agents` and `/agentmesh`, to start and follow AgentMesh runs.

[Unreleased]: https://github.com/fraa2a/saturn/compare/saturn-v1.12.0...main
[1.12.0]: https://github.com/fraa2a/saturn/releases/tag/saturn-v1.12.0
[1.11.0-6]: https://github.com/fraa2a/saturn/releases/tag/saturn-v1.11.0-6
[1.11.0-5]: https://github.com/fraa2a/saturn/releases/tag/saturn-v1.11.0-5
[1.11.0-4]: https://github.com/fraa2a/saturn/releases/tag/saturn-v1.11.0-4
[1.11.0-3]: https://github.com/fraa2a/saturn/releases/tag/saturn-v1.11.0-3
[1.11.0-2]: https://github.com/fraa2a/saturn/releases/tag/saturn-v1.11.0-2
[1.11.0-1]: https://github.com/fraa2a/saturn/releases/tag/saturn-v1.11.0-1
