# Saturn

Saturn is a coding agent for the terminal, built on [Pi](https://github.com/earendil-works/pi) by Earendil. It has its own command, home folder and look, and runs Pi's extensions, skills, prompt templates, themes and packages without changes.

Saturn is an independent fork. It is not made or supported by Earendil: do not report Saturn's problems to Pi's developers.

## Start

Saturn is not published yet. Build it from this checkout with Node.js 22.19 or newer:

```bash
npm ci --ignore-scripts
npm run build
node packages/coding-agent/dist/bundle/cli.js
```

The package's command is `saturn`. Its files live in `~/.saturn`.

At the first start Saturn offers to copy your settings, packages and sessions from an existing Pi. You can also run `saturn import-pi` at any time. Pi's files never change, and credentials are copied only if you ask.

Run `/login` inside Saturn to connect a provider, then describe a task.

## Documentation

- [Compatibility with Pi](docs/saturn/compatibility.md): what plugins find, and what Saturn does differently.
- [Updating from Pi](docs/saturn/upstream.md): how new versions of Pi are brought in.
- [Pi's documentation](packages/coding-agent/docs/index.md) applies to Saturn too: read `saturn` for `pi`, and `~/.saturn` for `~/.pi`.

## Permissions

Like Pi, Saturn has no permission system: it runs with the rights of the user who starts it. See [containerization](packages/coding-agent/docs/containerization.md) for stronger boundaries.

## Development

[AGENTS.md](AGENTS.md) has the rules and commands. The npm packages keep their `@earendil-works/pi-*` names, because Pi's plugins import them.

## Credits and license

Saturn exists thanks to [Pi](https://pi.dev), created by Mario Zechner and developed by Earendil and its contributors. Nearly all of the code here is theirs.

MIT, as Pi. The original copyright notice is in [LICENSE](LICENSE).
