# Output Compression

Saturn shortens the output of known commands before the model reads it. Turns that run through Claude Code are not covered: Claude Code runs its own tools.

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
- **Diffs, unknown programs and output under 2,000 characters pass unchanged.** So does output of several programs at once, except next to simple ones such as `cd` or `ls`, and output over 1 MB.
- **Nothing disappears silently.** One line says what was left out and which file holds the original. Colours are the exception: they carry no text.
- **If a filter fails, the original stays.**

For a package script the program is read from the `> command` line that npm and pnpm print.

The rules come from [RTK](https://github.com/rtk-ai/rtk) (Apache 2.0, see `LICENSE-RTK`). Its line caps, "ok" messages and rules that drop warnings or timings were left out. To turn the filters off, disable `output-filters` under Built-in in `saturn config`.

## Result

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
