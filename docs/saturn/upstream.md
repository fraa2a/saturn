# Updating from Pi

Saturn follows [earendil-works/pi](https://github.com/earendil-works/pi). Update often and in small steps: one release of Pi at a time.

## Once per clone

```bash
git remote add upstream https://github.com/earendil-works/pi.git
git remote set-url --push upstream no-push
```

Fetch without tags. Pi's `v*` tags would mix with Saturn's, and pushing one starts the release workflows.

## Each update

1. Start from an updated `main` with no local changes, and fetch the release:

   ```bash
   git switch main
   git pull --ff-only
   git fetch --no-tags upstream refs/tags/v1.12.0:refs/upstream/v1.12.0
   git switch -c chore/pi-1.12.0
   ```

2. Read what changed since the last update, above all in the files listed below:

   ```bash
   git log --oneline main..refs/upstream/v1.12.0 -- packages/coding-agent
   ```

3. Merge. Do not rebase or squash: Git needs the merge commit to know which commits Saturn already has, or the next update conflicts on all of them again. This also holds for the pull request, which must be merged with a merge commit.

   ```bash
   git merge refs/upstream/v1.12.0
   ```

4. Resolve conflicts (next section), then install and check:

   ```bash
   npm ci --ignore-scripts
   node scripts/generate-coding-agent-install-lock.mjs
   npm run check:all
   npm run build
   ./test.sh
   ```

5. Look for new places that need Saturn's identity:

   ```bash
   git diff main...HEAD -- packages/coding-agent/src | grep -E '^\+.*(CONFIG_DIR_NAME|"\.pi|~/\.pi|pi\.dev|earendil|\bpi (install|update|config|auth)\b)'
   ```

   - A project path built with `CONFIG_DIR_NAME` must use `projectConfigPath` (`src/core/project-config.ts`), otherwise `.pi` is ignored or, worse, loaded without trust.
   - A new entry that needs trust belongs in `trust-manager.ts`.
   - A new update, report or usage upload must depend on `IS_OFFICIAL_PI` (`src/core/distribution.ts`).
   - A new file in the agent folder belongs to a group in `src/core/pi-import.ts`.

6. Try it with an empty home folder: `saturn --help`, `saturn --version`, an interactive start, `saturn import-pi`, and an extension from `packages/coding-agent/examples/extensions`.

## Files that conflict

| File | What to keep |
|---|---|
| `README.md` | Saturn's |
| `LICENSE` | Pi's notice, always |
| `packages/coding-agent/package.json` | Pi's version and dependencies, with Saturn's `piConfig`, `bin` and `test` |
| `package-lock.json`, `packages/coding-agent/install-lock/` | Pi's, then set the `bin` name to `saturn` and regenerate the install lock |
| `packages/coding-agent/src/modes/interactive/interactive-mode.ts` | Pi's, with `APP_DISPLAY_NAME` in texts and the `IS_OFFICIAL_PI` checks |
| `packages/coding-agent/src/package-manager-cli.ts` | Pi's, with the `IS_OFFICIAL_PI` checks around the self-update |
| `packages/coding-agent/src/core/package-manager.ts`, `resource-loader.ts`, `settings-manager.ts`, `skills.ts`, `prompt-templates.ts`, `trust-manager.ts`, `extensions/loader.ts`, `src/extensions/mcp/config.ts` | Pi's, with `projectConfigPath` and `projectSettingsDir` for project paths |
| `packages/coding-agent/src/cli/args.ts`, `auth-command.ts` | Pi's, with `APP_NAME` in the help |
| `packages/ai/src/utils/oauth-page.ts` | Pi's, with the logo of `oauth-logo.ts` and its styles |
| `packages/coding-agent/vitest.config.ts` | Pi's, with the `pi-identity` plugin |

Sign-in and provider files are described in `docs/saturn/providers.md`.

Pi's changelogs come with each merge and are not edited. Pi's tests run with Pi's identity, so they should not need changes. If a test fails only in Saturn, look first at `packages/coding-agent/test/saturn/pi-identity.mjs`: it stops with a clear error when `src/config.ts` changes shape.

## Tests on Windows

On Windows 64 tests of `packages/coding-agent` fail, in Pi as in Saturn: on 2026-12-25 the same 64 failed on both, on one PC. They stay as they are, so compare names before and after an update instead of expecting zero.

- **22 create symbolic links**, which Windows allows only with Developer Mode or as administrator.
- **The others expect Linux or macOS:** `/` in paths, the home folder from `HOME`, files made unreadable with `chmod`, shell scripts standing in for npm or pnpm, and ends by signal. A few also see the user's own `~/.agents`, because the temporary folder is inside the home folder.

## Workflows

`.github/workflows` comes from Pi. Some workflows publish releases, packages or model catalogs, or close issues and pull requests of new contributors. Disable the ones Saturn does not use in the repository's Actions settings instead of deleting the files, which would conflict at each update.
