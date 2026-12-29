<p align="center">
  <img src="./apps/web/public/saturn-icon.svg" width="80" height="80" alt="Saturn logo" />
</p>

<h1 align="center">Saturn</h1>

<p align="center">Open-source multi-agent control plane and workspace for coding agents.</p>

Saturn runs the coding agents on your machine (Claude Code, Codex, OpenCode, Grok Build, Antigravity, Kiro, Pi, Muse Code, fx, GitHub Copilot, and any [ACP](./docs/user/providers-acp.md) agent) behind one fast desktop, web, and mobile interface.

## Features

- **AgentMesh v2**: Lead and parallelize work across multiple coding agents with tracked runs, isolated git worktree workers, shared plans, and completion gates.
- **Second Brain**: Persistent cross-session memory that stores project maps, architecture decisions, lessons learned, and known commands so agents start with context instead of rediscovering the repository.
- **Output Compression**: Compresses verbose command, test, and build output before it consumes context window budget while keeping actionable diagnostics intact.
- **Approvals**: In Supervised mode agents wait for your approval before they act, from desktop, web, or phone. The AgentMesh page also collects AgentMesh runs waiting on you, workflow questions, and scheduled tasks drafted by agents.
- **Multi-surface and remote ready**: One local or remote server shared across desktop, web, and mobile clients over LAN, Tailscale, or tunnel connections.
- **Built-in Git workflows**: Isolated worktrees per thread, inline diff review, and one-click commit, push, and pull request flows.

## Install

Desktop app for Windows: download the installer from [releases](https://github.com/fraa2a/saturn/releases/latest).

Command line, Linux and Apple silicon Macs:

```sh
curl -fsSL https://github.com/fraa2a/saturn/releases/latest/download/install.sh | sh
```

Command line, Windows (PowerShell):

```powershell
irm https://github.com/fraa2a/saturn/releases/latest/download/install.ps1 | iex
```

Run `saturn` to start and `saturn update` to update. See [Install Saturn](./docs/user/install.md) for the other options.

## Development

Build and run from source:

```bash
vp i
vp run dev
```

See [docs/operations/00_development.md](./docs/operations/00_development.md) for setup details and [docs/internals/01_architecture.md](./docs/internals/01_architecture.md) for the architecture overview.

## Attribution and License

Saturn is an unofficial fork built on the open-source [T3 Code](https://github.com/pingdotgg/t3code) codebase by T3 Tools, Inc., licensed under the [MIT License](./LICENSE).

Saturn is not affiliated with, endorsed by, or an official release of T3 Tools, Inc. See [LICENSE](./LICENSE) and [TRADEMARK.md](./TRADEMARK.md) for license and trademark terms.
