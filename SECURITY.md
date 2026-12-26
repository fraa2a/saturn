# Security

## Report a vulnerability

Use [a private report on GitHub](https://github.com/fraa2a/saturn/security/advisories/new), not an issue. Say what an attacker gains, the steps to reproduce it, and the version (`saturn --version`) or commit. Only the latest release gets fixes.

A problem that is also in [Pi](https://github.com/earendil-works/pi), on which Saturn is built, is fixed in Saturn when it is reported here. Pi has its own security policy.

## What to expect from Saturn

Saturn runs on your computer with your rights, and has no sandbox and no permission system. To limit what it can reach, run it in a [container or virtual machine](packages/coding-agent/docs/containerization.md).

It trusts your user account and the files that account can write: `~/.saturn`, your shell's startup files, extensions, skills and `AGENTS.md`. Text in a repository can steer a model, so open only repositories, and install only extensions, that you trust.

## In scope

- The `saturn` command, the desktop app and its engine
- The installer and `install.ps1`
- Leaks of sign-ins or keys that Saturn stores
- Loading a project's extensions or settings without the trust Saturn asks for

## Out of scope

- What the model decides to do, and prompt injection
- Extensions, skills and packages that you installed
- Attacks that first need to change files of your own account
- Settings weakened on purpose
