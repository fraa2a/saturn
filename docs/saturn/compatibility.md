# Compatibility with Pi

Saturn runs Pi's plugins unmodified. This page says what they find, and what Saturn does differently.

## What plugins find

| Plugins use | In Saturn |
|---|---|
| Imports from `@earendil-works/pi-*` (and the older `@mariozechner/pi-*`) | The same package names and exports |
| `getAgentDir()`, `CONFIG_DIR_NAME` | `~/.saturn/agent`, `.saturn` |
| `PI_CODING_AGENT_DIR` | Set by Saturn to its own agent folder |
| `PI_CODING_AGENT_SESSION_DIR` | Set when `SATURN_CODING_AGENT_SESSION_DIR` is set, otherwise unset |
| `PI_CODING_AGENT` | `true` |
| The `pi` section of a package.json | Read as in Pi |
| A project's `.pi` folder | Read where `.saturn` does not have the same entry |
| A path written as `~/.pi/agent` in the plugin | Still Pi's real folder: see below |

### Variables

Saturn takes its own settings only from `SATURN_CODING_AGENT_DIR` and `SATURN_CODING_AGENT_SESSION_DIR`. Pi's variables may come from the shell and mean the user's Pi, so Saturn replaces them for its extensions and child processes and never reads them.

A `pi` started by Saturn, for example from its shell tool, inherits these variables and therefore works in Saturn's home. This is on purpose:

- plugins and skills that start a script need the variables to find Saturn's files;
- both programs use the same file formats and the same lock on `auth.json`, so a renewed sign-in stays valid for both;
- the user's `~/.pi` is not touched.

To start Pi with its own home from inside Saturn:

```bash
env -u PI_CODING_AGENT_DIR -u PI_CODING_AGENT_SESSION_DIR pi
```

Plugins that start subagents by running the current program again start Saturn. Plugins that run `pi` by name need Pi on the `PATH`.

### Project folders

Each entry (`settings.json`, `mcp.json`, `SYSTEM.md`, `APPEND_SYSTEM.md`, `extensions`, `skills`, `prompts`, `themes`) is looked up on its own: `.saturn/<entry>` when it exists, else `.pi/<entry>`. The two are not merged. For example, with `.saturn/settings.json` and `.pi/skills`, Saturn uses its own settings and Pi's skills.

Changing project settings edits the file that was read. In a project that only has `.pi/settings.json`, `saturn install -l` changes that file and installs next to it, so the project keeps working for people who use Pi.

Project trust covers both folders: nothing in `.pi` is loaded before the project is trusted. Trust decisions are Saturn's own and are not imported.

`~/.pi` is Pi's home and is never taken for the project folder of the home directory.

### Limits

- A plugin that writes `~/.pi/agent` in its code, without reading the variable, uses Pi's real folder. Saturn does not redirect it.
- A plugin that writes `.pi/` into a project keeps doing so. Saturn reads the entries listed above from there.
- Configuration files that belong to one extension, such as `web-search.json`, are not copied by the import, which names them.

## Import

At the first interactive start, when `~/.pi/agent` exists and Saturn has not been used, Saturn offers to copy from it. `saturn import-pi` does the same at any time. Print, JSON and RPC modes never ask.

- It copies, and never changes `~/.pi`.
- Files and settings Saturn already has are kept, and named at the end. Lists of packages and resource paths are joined.
- `quietStartup: true` becomes `"header"`: the listing stays hidden, and the logo shows.
- `npm` and `git` packages are copied as a whole, and only when Saturn has none.
- Links that point inside `~/.pi/agent` point to the copy instead.
- Credentials are off by default. Many providers replace the refresh token at each renewal, so of two programs that share one sign-in, one can be signed out. Signing in again with `/login` avoids it.

## What Saturn does differently

| Feature | Saturn |
|---|---|
| `update` of the program itself, `PI_SELF_UPDATE_COMMAND` | Off, with a message: it would install Pi over Saturn. Updating packages and model catalogs works |
| Notice of new versions | Off: it announces Pi's releases |
| What's new at startup | Off. `/changelog` shows Pi's changelog, under that name |
| Startup | Shows the header with its own logo and not the list of loaded resources (`quietStartup` is `"header"` by default, `false` brings the list back). The themes `saturn-dark` and `saturn-light` are the default |
| `/bug` | Saves a zip archive in the current directory. The upload to Pi's developers is off |
| First-time setup and analytics choice | Off, as Pi does for every fork |

Still used from Pi's side: the model catalogs and the `/share` viewer on pi.dev (change the viewer with `PI_SHARE_VIEWER_URL`), and the Radius sign-in. `PI_OFFLINE`, `PI_PACKAGE_DIR` and the other `PI_*` variables keep their names.

`saturn --version` prints Saturn's own version. Plugins still read Pi's from `VERSION`, and the startup header shows both. See [versions and releases](releasing.md).

## In the code

| File in `packages/coding-agent` | Role |
|---|---|
| `package.json` (`piConfig`, `bin`) | Name, folder, version and command |
| `src/core/distribution.ts` | What is off in a fork |
| `src/core/pi-env.ts` | Pi's variables |
| `src/core/project-config.ts` | `.saturn` and `.pi` project folders |
| `src/core/pi-import.ts`, `src/cli/pi-import.ts`, `src/modes/interactive/components/pi-import.ts` | Import |
| `test/saturn/` | Saturn's tests, and `pi-identity.mjs`, which runs Pi's tests with Pi's name and folders |
