# Saturn

Saturn is a coding agent for the terminal, with an app for Windows, built on [Pi](https://github.com/earendil-works/pi) by Earendil. It has its own command, home folder and look, and runs Pi's extensions, skills, prompt templates, themes and packages without changes.

Saturn is an independent project. It is not made or supported by Earendil: do not report Saturn's problems to Pi's developers.

## Start

On Windows, in PowerShell:

```powershell
irm https://github.com/fraa2a/saturn/releases/latest/download/install.ps1 | iex
```

This installs the app and the `saturn` command together, for your user only and without needing Node.js. Run the same command again to update. Windows lists them as one app, Saturn: uninstalling it removes both and keeps `~/.saturn`, with your conversations and sign-ins.

For the command alone, on any system with Node.js 22.19 or newer:

```bash
npm install -g --cpu=none https://github.com/fraa2a/saturn/releases/latest/download/saturn-agent.tgz
```

It installs next to Pi and changes nothing of it. `--cpu=none` skips a second copy of Claude Code (over 300 MB) that comes with Claude's SDK: Saturn uses the one you have. Run the same command again to update.

To build it from a checkout instead:

```bash
npm ci --ignore-scripts
npm run build
node packages/coding-agent/dist/bundle/cli.js
```

The package's command is `saturn`. Its files live in `~/.saturn`.

At the first start Saturn offers to copy your settings, packages and sessions from an existing Pi. You can also run `saturn import-pi` at any time. Pi's files never change, and credentials are copied only if you ask.

Run `/login` inside Saturn to connect a provider, then describe a task. If Claude Code is installed and signed in, its models are already in the list (`ctrl+l`) and answer through it.

## Documentation

- [Compatibility with Pi](docs/saturn/compatibility.md): what plugins find, and what Saturn does differently.
- [Providers](docs/saturn/providers.md): what each sign-in allows, and how Claude Code is used.
- [AgentMesh](docs/saturn/agents.md): start a run and follow its agents from Saturn.
- [Versions and releases](docs/saturn/releasing.md): Saturn's own numbers, its [changelog](CHANGELOG.md) and how a release is made.
- [Updating from Pi](docs/saturn/upstream.md): how new versions of Pi are brought in.
- [Output compression](docs/saturn/compression.md): which command output Saturn shortens, and what it saves.
- [Learning from sessions](docs/saturn/experience.md): what Saturn learns about a repository, without asking a model.
- [Pi in Rust](docs/saturn/pi-rust.md): why Saturn stays on the TypeScript Pi.
- [Pi's documentation](packages/coding-agent/docs/index.md) applies to Saturn too: read `saturn` for `pi`, and `~/.saturn` for `~/.pi`.

## Permissions

Like Pi, Saturn has no permission system: it runs with the rights of the user who starts it. See [containerization](packages/coding-agent/docs/containerization.md) for stronger boundaries.

## Development

[CONTRIBUTING.md](CONTRIBUTING.md) explains branches, pull requests and checks, [AGENTS.md](AGENTS.md) the rules and commands for the code. The npm packages keep their `@earendil-works/pi-*` names, because Pi's plugins import them.

## Credits and license

Saturn exists thanks to [Pi](https://pi.dev), created by Mario Zechner and developed by Earendil and its contributors. Nearly all of the code here is theirs.

MIT, as Pi. The original copyright notice is in [LICENSE](LICENSE).
