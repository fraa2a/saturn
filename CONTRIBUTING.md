# Working on Saturn

Saturn is [fraa2a/saturn](https://github.com/fraa2a/saturn). Issues and pull requests belong there.

## Set up

With Node.js 22.19 or newer:

```bash
npm ci --ignore-scripts
npm run build
node packages/coding-agent/dist/bundle/cli.js
```

[AGENTS.md](AGENTS.md) has the rules for the code and the commands to check and test it.

## Branches and pull requests

- `main` always builds. Nobody pushes to it directly: every change comes from a pull request whose checks passed.
- Branches are short and named after the change: `feat/`, `fix/`, `refactor/`, `docs/`, `build/` or `chore/`.
- Titles follow [Conventional Commits](https://www.conventionalcommits.org): `feat(desktop): add a light theme`.
- Merge with **squash**, which keeps one commit for each change. The exception is an update of Pi: it needs a **merge commit**, or the next update conflicts on everything again.
- GitHub deletes the branch once it is merged.

## Checks

`Saturn CI` runs on every pull request and on `main`: formatting, types, the build and the tests. The rules of `main` ask for one check, `Required checks`, which passes when all the others did.

`CodeQL` looks for security problems in the code that Saturn distributes. What it finds is in the repository's Security tab.

The other files in `.github/workflows` are Pi's. They are disabled, not deleted, because deleting them would conflict at each update.

## Dependencies

Dependabot opens pull requests once a week for what Saturn adds: the desktop app, its Rust crates and the actions of Saturn's workflows. Pi's own dependencies change with each update of Pi, so here they only get security updates.

A dependency is always pinned to an exact version. See "Dependency and Install Security" in [AGENTS.md](AGENTS.md).

## New versions of Pi

A weekly workflow opens an issue when Pi has a new release. [docs/saturn/upstream.md](docs/saturn/upstream.md) explains the update.

## Security

[SECURITY.md](SECURITY.md) says what counts as a vulnerability and how to report one in private.
