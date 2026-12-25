# Output Compression

Saturn shortens tool results once, before the model reads them. This covers every provider, ChatGPT sign-in included, and also Claude Code, which [runs its own tools](#claude-code).

## Command filters

`packages/coding-agent/src/extensions/output-filters` acts on the `bash` and `powershell` tools.

| Removed | From |
|---|---|
| Colours, progress bars, equal lines repeated 3 or more times | every program below |
| Download lines | npm, pnpm, yarn, bun, pip, uv, poetry, bundle, composer, brew, Maven, Gradle |
| Routine steps, such as `Compiling x v1.0` or `Using x 1.0` | cargo, trunk, pip, bundle, make, Gradle, swift, terraform, tofu, ansible-playbook, pre-commit |
| Passing tests under 100 ms | vitest, jest, pytest, cargo |
| The end of lines over 1,000 characters | rg, grep |
| Colours, progress and repeats only | tsc, vite, eslint, biome, prettier, next, webpack, rollup, turbo, nx |

What never happens:

- **A line that may report a problem is not removed**: errors, warnings, failures, deprecations and the like (`KEEP_LINE` in `rules.ts`).
- **Diffs and output under 2,000 characters pass unchanged.** Unknown programs pass unchanged too, unless they print JSON. So does output of several programs at once, except next to simple ones such as `cd` or `ls`, and output over 1 MB.
- **Nothing disappears silently.** One line says what was left out, that errors and warnings are all shown, and which file holds the original. Without the middle part Claude Haiku opened the original in 3 of 4 runs to look for more. Colours are the exception: they carry no text.
- **If a filter fails, the original stays.**

For a package script the program is read from the `> command` line that npm and pnpm print.

The rules come from [RTK](https://github.com/rtk-ai/rtk) (Apache 2.0, see `LICENSE-RTK`). Its line caps, "ok" messages and rules that drop warnings or timings were left out. To turn off all the filters on this page, disable `output-filters` under Built-in in `saturn config`.

## Content filters

They look at what a result holds instead of the program that printed it. Results that a script reads itself are never touched.

| Content | From | Becomes |
|---|---|---|
| JSON, or one object per line | any command, MCP tools, `codemode` scripts that call them | JSON without indentation, with arrays of 5 or more objects as tables |
| Search results | `rg`, `grep`, `git grep`, the `grep` tool | each file's path once, then its lines, like `rg --heading` |
| Web pages | `curl`, `wget`, PowerShell's web commands, MCP tools | the text a reader sees: headings, lists, tables, code and links |

```text
{"total":2,"servers":<table 1>}

<table 1>, 2 rows
id,name,owner.team
1,web,core
2,api,
```

- **JSON and searches lose no data.** JSON that parsing would change, such as repeated keys or very long numbers, passes unchanged. The tests turn 300 generated documents into tables and back.
- **Pages do lose their markup**, so a line names the file with the original. Pages from `localhost`, `*.local` and `*.test` pass unchanged: there the markup is usually the point. So do pages with little text, which scripts fill in.
- **JSON files shown with `cat` and the like pass unchanged**, because an edit needs their exact text.
- **Tables stop at 16 columns.** Wider ones, common in GitHub's API, only lose their indentation: a model easily misses the right column.
- **A long MCP result is read again in full.** Saturn cuts such results in the middle; the compact form often fits whole.
- **Not covered:** web pages that an MCP server returns through a `codemode` script, which is how Saturn calls MCP tools by default.

The table and heading ideas come from [Headroom](https://github.com/headroomlabs-ai/headroom) (Apache 2.0). The code is Saturn's own.

## Logs

When the model reads a whole `.log` file with the `read` tool, Saturn counts the routine lines in place:

```text
08:15:10 info  GET /orders/853 200 14ms
[lines 896-911: routine]
08:15:11 info  config reloaded: db.pool.max 20 -> 2
```

- **Routine** is a kind of line that comes 10 times or more and differs only in numbers or ids. The first 3 of each kind stay.
- **What always stays:** lines that may report a problem, HTTP statuses from 400 up, stack traces, and rare lines. Numbers keep their length, so a request that took 45,210 ms is rare among those of 45 ms.
- **The whole log is covered.** A read stops at 50 KB; the short form often fits all of it, up to 5 MB of log.
- **Reads with an offset or limit stay exact**, and so does what `cat` and `tail` print.

## Claude Code

Claude Code runs its own tools, so Saturn passes their results through its `PostToolUse` hook, which may replace a result before Claude reads it. The filters are the same; permissions, settings and sign-in are not touched.

| Claude Code's tool | What happens |
|---|---|
| `Bash`, `PowerShell` | Command and content filters |
| `Grep` | Results grouped by file |
| MCP tools | JSON and page filters |
| `Read` and all others | Nothing. An edit needs the exact text of a file |

- **Output over 30,000 characters:** Claude Code saves it and shows Claude only the first 2,000, so Claude searches the file with more calls. When the filters bring it under 10,000 characters, Claude gets all of it at once.
- **Failed commands are not covered.** Claude Code has no way to replace the result of a command that ends with an error, such as a test run with failures.
- **Only turns inside Saturn.** `claude` started on its own is not changed.
- If one of your own Claude Code hooks also replaces the result, the last one to finish wins.

Measured with Claude Haiku. Means per run, in tokens. Every answer was right.

| Task | Runs | New input before | after | All input, cache included, before | after |
|---|---|---|---|---|---|
| json | 2 | 33697 | 25276 | 127361 | 118936 |
| install | 3 | 24485 | 20898 | 275854 | 114561 |

- **`install` needs one command instead of several**, which is where most of its saving comes from.
- **About 55,000 tokens of each call are Claude Code's own prompt, tools and the user's settings**, so the share saved is smaller than in Saturn's own turns.
- **`page` did not change**: Claude saved the page to a file or searched the saved output.

## Result of the command filters

The same ten tasks, 5 runs each, before and after. Cost in US cents per run.

| Task | Tool output before | after | Cost before | after | Passed before | after |
|---|---|---|---|---|---|---|
| install | 48896 | 339 | 0.215 | 0.015 | 5/5 | 5/5 |
| tests | 15477 | 4074 | 0.100 | 0.059 | 5/5 | 5/5 |
| bundle | 34559 | 4513 | 0.244 | 0.057 | 5/5 | 5/5 |
| types | 12118 | 12106 | 0.116 | 0.088 | 5/5 | 5/5 |
| diff | 39052 | 38901 | 0.121 | 0.120 | 5/5 | 5/5 |
| json | 24187 | 24187 | 0.134 | 0.132 | 5/5 | 5/5 |
| docs | 14788 | 14788 | 0.055 | 0.055 | 5/5 | 5/5 |
| search | 385 | 385 | 0.019 | 0.020 | 5/5 | 5/5 |
| feature | 9782 | 10654 | 0.071 | 0.072 | 3/5 | 3/5 |
| log | 54165 | 25661 | 0.315 | 0.158 | 5/5 | 4/5 |

- **`install` and `tests` are the filters' gain**: 93% and 41% less cost. They make up 17% of the cost of the whole set.
- **`bundle` is chance in this table.** It was measured again after `ls` was allowed beside a search, and this time the model never ran the search that returns 51 KB. Run by hand, that search goes from 51,322 characters to 1,351.
- **`log` is chance.** No filter acted there. The failed run stopped at the first timeouts and did not look further back.
- **`types` lost its colours**, a quarter of the compiler's output, but the model's other commands vary more than that.

## Result of the content filters

5 runs each with `gpt-6-luna`, 3 or 4 for MCP. "Before" is Saturn with the command filters; for the page it is 1.11.0 without filters.

| Task | Tool output before | after | Cost before | after | Passed before | after |
|---|---|---|---|---|---|---|
| json | 24187 | 8186 | 0.132 | 0.056 | 5/5 | 5/5 |
| page | 50906 | 24509 | 0.174 | 0.084 | 5/5 | 5/5 |
| MCP, 300 orders | 40596 | 10244 | 0.169 | 0.071 | 1/4 | 3/3 |

- **All three cost 52% to 58% less.**
- **The MCP answers became right.** Without the filter the result is cut in the middle and full of escaped quotes. The order in question was still visible, but the model mostly gave it the wrong country. Few runs, made by hand and not in the bench.
- **`search` does not change**: the model asks only for file names. On two saved searches the grouped form is 13% and 33% shorter.
- **The other tasks passed 5 of 5 with costs in their usual range**, `log` included. `feature` was run again later: 2 of 8, by the same mistake as before (see below).

## Result of the log filter

The eleven tasks, 8 runs each, both versions at the same time on 2026-12-25. "Before" has the command and content filters only; "after" also has [experience](experience.md) and the log filter.

| | Passed | Tool output | Cost | Cost range |
|---|---|---|---|---|
| All tasks, before | 83/88 | 13633 | 0.074 | 0.009 to 0.454 |
| All tasks, after | 82/88 | 11948 | 0.064 | 0.018 to 0.149 |
| `log`, before | 6/8 | 31049 | 0.189 | 0.079 to 0.454 |
| `log`, after | 7/8 | 10535 | 0.077 | 0.049 to 0.113 |

- **The gain is the log filter's.** Without `log`, both versions cost 0.063 per run.
- **`feature` passed 6 of 8 before and 3 of 8 after.** Nothing in between touches that task, and it has ranged from 1 of 4 to 3 of 5 in every version.

## The tasks

`scripts/compression-tasks.mjs` writes each project and checks the result itself, by running the code or by looking for the facts in the answer.

| Task | Output it is about | Source |
|---|---|---|
| `tests` | 102 vitest tests, 3 failing | written for the bench |
| `types` | TypeScript errors in 8 files | written for the bench |
| `diff` | a 38 KB commit with one wrong hunk | Pi's TUI at fixed commits, plus the hunk |
| `search` | ripgrep over sources | Pi's TUI at a fixed commit |
| `install` | npm spinner, fetch lines, one warning | synthetic |
| `json` | 160 records | synthetic |
| `bundle` | Vite's size report | a real build of generated sources |
| `log` | 1,400 lines with one cause | synthetic |
| `feature` | reading and changing a source file | Pi's TUI at a fixed commit |
| `docs` | a 15 KB manual | Pi's settings page |
| `page` | a 55 KB web page, needs the network | Node.js 22.0.0 documentation |

## Without compression

Measured on 2026-12-25 on Windows with Saturn 1.11.0, `gpt-6-luna`, low thinking, 5 runs per task. Means per run: tokens, tool output in characters, cost in US cents at API prices.

| Task | Passed | Calls | New input | Cached input | Output | Tool output | Cost | Cost range | Seconds |
|---|---|---|---|---|---|---|---|---|---|
| tests | 5/5 | 6 | 6834 | 15003 | 330 | 15477 | 0.100 | 0.095 to 0.103 | 17 |
| types | 5/5 | 7 | 6669 | 27544 | 433 | 12118 | 0.116 | 0.089 to 0.172 | 20 |
| diff | 5/5 | 2 | 11517 | 1222 | 88 | 39052 | 0.121 | 0.119 to 0.121 | 5 |
| search | 5/5 | 2 | 963 | 1620 | 148 | 385 | 0.019 | 0.013 to 0.022 | 5 |
| install | 5/5 | 2 | 20984 | 1213 | 73 | 48896 | 0.215 | 0.215 to 0.215 | 5 |
| json | 5/5 | 2 | 12865 | 1219 | 87 | 24187 | 0.134 | 0.134 to 0.134 | 5 |
| bundle | 5/5 | 5 | 22352 | 9953 | 209 | 34559 | 0.244 | 0.045 to 0.378 | 11 |
| log | 5/5 | 4 | 27737 | 28990 | 172 | 54165 | 0.315 | 0.060 to 0.516 | 8 |
| feature | 3/5 | 5 | 4297 | 8802 | 378 | 9782 | 0.071 | 0.059 to 0.083 | 14 |
| docs | 5/5 | 2 | 4934 | 1215 | 84 | 14788 | 0.055 | 0.054 to 0.056 | 4 |

`page` was added later and is not in this table.

All 50 runs cost $0.069. One round of the ten tasks costs 1.25 to 1.72 cents.

`docs` comes from a second set of 5 runs: in the first the model read Saturn's own settings page instead of the project's file, so the file was renamed.

## What the measure says

- **About half of the input is tool output** (46%, counting 4 characters per token). The rest is the system prompt, the tools and the conversation, which compression does not touch.
- **`install`, `json` and `diff` barely vary** (at most 2%), so a filter's effect shows at once. The spinner is the clearest gain. The diff is not: diffs stay whole.
- **`log` and `bundle` vary up to nine times**, because the model sometimes reads the whole file and sometimes searches it. Compare them by tool output per command, not by total cost.
- **One very long line is expensive.** In 3 of 5 `bundle` runs a search matched a line of generated data and returned 51 KB.
- **`feature` fails 2 times in 5 without compression.** The model ignores the limit when the query is empty.

## Limits

- One small model, one system, short tasks. Long sessions send the same output again at every call, so their share may be higher.
- Cached input depends on the provider's cache at that moment.

## Measure again

It uses the sign-ins of the installed Saturn and spends its quota.

```bash
npm run build
node scripts/compression-bench.mjs --out /tmp/compression --repeat 5
```

`--tasks install,json` runs some of them, `--model` picks another model and `--cli` another Saturn.
