# Pi in Rust

Saturn is built on the TypeScript Pi. The plan was to look again at a Rust version once it runs our plugins and follows the current Pi. Checked on 2026-12-25, from the projects' own documents: none does, so Saturn stays on the TypeScript Pi.

| Project | Follows the current Pi | Runs Pi's plugins | Licence |
|---|---|---|---|
| [pi_agent_rust](https://github.com/Dicklesworthstone/pi_agent_rust) 0.9.0 | No: "no longer trying to be a strict drop-in replacement" | In part: its own QuickJS runtime with stand-ins for Node, where `fs` writes stay in memory and `net` is a stub | MIT with a rider that grants OpenAI and Anthropic, and whoever acts for them, no rights, tests included |
| [pi-rust](https://github.com/bigfish1913/pi-rust) | No: it began as a port and went its own way | No: plugins are Rust libraries with its own interface | Not checked |

- **Nothing was run.** The first condition fails by the projects' own words, and the rider of `pi_agent_rust` covers testing. It would also have to be passed on with Saturn.
- **Look again** when one of them states that it follows Pi's current plugin interface, under a licence without that rider.
