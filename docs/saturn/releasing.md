# Versions and releases

## Version numbers

Saturn follows [Semantic Versioning](https://semver.org) with its own numbers, from 1.12.0 on:

- **Major:** a setting, command or file of the user stops working and has to be changed by hand.
- **Minor:** something new, or an update of Pi.
- **Patch:** only fixes.

Before 1.12.0 a release was named after its version of Pi, such as `1.11.0-6`.

Two numbers live in `packages/coding-agent/package.json`:

| Field | Whose | Used for |
|---|---|---|
| `version` | Pi's | Plugins, requests to providers, Pi's changelog. It changes only with an update of Pi, in all packages together |
| `piConfig.version` | Saturn's | `saturn --version`, the header, crash and bug reports, the app and its installer, releases |

In the code they are `VERSION` and `APP_VERSION` (`src/config.ts`). The packed `saturn-agent` has Saturn's in `version`, because npm reads it, and keeps Pi's in `piConfig.piVersion`.

## Changelog

`CHANGELOG.md` at the root is Saturn's. A pull request that changes something a user notices adds a line under `[Unreleased]`, in the words of a user. The changelogs in `packages/` are Pi's and are not edited.

## Release

1. In a pull request titled `chore: release <version>`, set `piConfig.version`, rename `[Unreleased]` in `CHANGELOG.md` to `[<version>] - <date>` with a line that says which Pi it is built on, open a new empty `[Unreleased]`, and update the links at the end of the file.
2. Once it is merged, tag that commit of `main`:

   ```bash
   git switch main && git pull
   git tag saturn-v<version>
   git push origin saturn-v<version>
   ```

`saturn-release.yml` then builds `saturn-agent.tgz`, `Saturn-setup.exe` and `install.ps1` on Windows and publishes them, with the notes from the changelog and the install commands from `.github/release-notes.md`. It stops if the tag, the version and the changelog do not agree. The install commands always download the latest release, so publishing it is what makes it the version people get.

To build the same files on your PC, see [the app's README](../../apps/desktop/README.md).
