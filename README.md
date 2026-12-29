<p align="center">
  <img src="./apps/web/public/saturn-icon.svg" width="80" height="80" alt="Saturn logo" />
</p>

<h1 align="center">Saturn 2.0</h1>

<p align="center">Open-source multi-agent control plane and workspace for coding agents.</p>

Saturn runs the coding agents on your machine (Claude Code, Codex, OpenCode, Grok Build, Antigravity, Kiro, Pi, Muse Code, fx, GitHub Copilot, and any [ACP](./docs/user/providers-acp.md) agent) behind one fast desktop, web, and mobile interface.

## Saturn 2.0 Features

- **AgentMesh v2**: Lead and parallelize work across multiple coding agents with tracked runs, isolated git worktree workers, shared plans, and completion gates.
- **Second Brain**: Persistent cross-session memory that stores project maps, architecture decisions, lessons learned, and known commands so agents start with context instead of rediscovering the repository.
- **Output Compression**: Compresses verbose command, test, and build output before it consumes context window budget while keeping actionable diagnostics intact.
- **Human-in-the-Loop Approvals**: Pause sensitive shell commands, file edits, and agent actions for explicit approval from desktop, web, or phone.
- **Business Brain**: Keeps product goals, operational playbooks, and business context accessible alongside your codebase for end-to-end engineering and business workflows.
- **Multi-surface and remote ready**: One local or remote server shared across desktop, web, and mobile clients over LAN, Tailscale, or tunnel connections.
- **Built-in Git workflows**: Isolated worktrees per thread, inline diff review, and one-click commit, push, and pull request flows.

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
