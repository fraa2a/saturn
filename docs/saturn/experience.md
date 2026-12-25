# Learning From Sessions

Saturn uses what earlier sessions in a repository showed to spend less in the next ones. No model is asked: everything here comes from exit codes, error messages and counts. Worktrees of a repository share what was learned.

The idea of the three parts comes from [TokenEconomizer](https://github.com/microsoft/TokenEconomizer) (MIT). The code is Saturn's own.

## Repository facts

`packages/coding-agent/src/extensions/repository-facts` watches the commands sessions run and learns two kinds of facts:

- **What to use instead:** `pytest` fails here (command not found); `python -m pytest` works.
- **What works:** the commands that test, build or check the project and ended well.

| Rule | Value |
|---|---|
| Sessions that must agree before a fact is used | 3 |
| Sessions in a row that contradict it before it is dropped | 2 |
| Facts a session starts with | up to 4 replacements and 5 commands |

- **A command that works is kept whole**, only its flags for more or less output are dropped. Without its arguments it could do something else, such as run no tests and still end well. One with quotes, paths outside the project or anything that could be a secret is not kept. Of a replacement only the way to start the program is kept.
- **Output is never kept.** A command counts only when its exit code is certainly the program's: not in a pipe, not before `;`, not with variables set in front of it.
- **A failing test is not a fact.** Only a program that could not start is.
- **Confirmed facts go to the brain** with `agentmesh brain learn`, so Claude and Codex find them too. Dropped ones are marked there as superseded. Without AgentMesh, or in a repository it does not know, facts stay in Saturn.
- **`/facts`** lists them and lets you forget one for good.
- **Not covered:** commands Claude Code runs with its own tools.

The counts are in `~/.saturn/agent/repositories`. To turn a part off, disable it under Built-in in `saturn config`.

## Unused tools

Every loaded tool is described to the model in every request. `packages/coding-agent/src/extensions/unused-tools` leaves out the tools of plugins and MCP servers that a repository's recent sessions did not use.

- **When:** after 10 prompts over at least 2 sessions without a use, or after 5 sessions of any length. One use starts the count again.
- **What stays:** Saturn's own tools, tools you name with `--tools` or in the `defaultTools` setting, and everything in a conversation you resume. MCP tools that load on demand, which is the default, cost nothing and are not counted.
- **`/tools`** brings them back and keeps them from then on: `/tools deploy`, or no name to choose from a list. Saturn says once which tools it left out, and the model knows their names, so it can ask for one.

## Stuck agents

When the same error comes back 3 times in the work on one prompt, `packages/coding-agent/src/extensions/stuck-agent` takes the agent back to before the first of them. The failed attempts leave the conversation, so later requests no longer pay for them, and a note takes their place: the error, what was tried, and where the files stand.

- **Same error** means the same tool and the same text, numbers and colours aside. An error that changes is progress. Very short failures, such as a search without matches, do not count.
- **Files stay as they are in your own folders.** The note tells the agent that its changes are still there. Only in the worktree of an AgentMesh worker does Saturn put the files back too, with uncommitted work from before the error. Ignored files are not touched, and nothing is put back when the worker committed in the meantime.
- **AgentMesh workers have it too**, with the [output filters](compression.md), although AgentMesh starts them without extensions.
- **Once per prompt.** If the agent gets stuck again, Saturn only warns you.
- **Nothing is lost:** the session file keeps the attempts, and `/tree` shows them.
- **Not covered:** turns that Claude Code runs with its own tools.
- With Git's `core.autocrlf` on, restored files get the line endings Git gives them on checkout.

## What it saves

Measured on 2026-12-25 on Windows with `gpt-6-luna`, low thinking. "Before" is Saturn with output compression only. Costs are US cents at API prices.

**Later sessions in a repository.** "Run the tests and say how many pass", in a small Python project whose tests a plain `unittest` run does not find, with a plugin of 12 tools the task does not need. Five repositories that had already seen eight sessions, 4 new sessions each:

| | Right | Model calls | Cost per session |
|---|---|---|---|
| Before | 16/20 | 8.2 | 0.060 |
| With facts and unused tools | 20/20 | 3.0 | 0.022 |

The first three sessions cost the same as before: there is nothing to know yet.

**A stuck agent.** A local stand-in for the model repeats one failing command three times, then does five more steps. After the third failure the conversation sent to the model is 83% shorter in total (16,083 characters instead of 95,769), and in a worker's worktree the files are back. With a real model the saving depends on how long the failures are.

**Single sessions do not get cheaper.** The [tasks for output compression](compression.md#the-tasks), 4 runs each, passed 41 of 44 before and after. Cost per run was 0.071 before and 0.088 after. The difference comes from `log`, where the model sometimes prints the whole file: over 12 more runs that task ranged from 0.06 to 0.45 in both versions. Every run there is a repository's first session.

An earlier version remembered commands without their arguments. Sessions became cheaper and wrong: 2 right answers of 9. That is why whole commands are kept, and why the prompt asks to run them as written.

Measure again with `node scripts/experience-bench.mjs --out <folder>` after `npm run build`. It spends real quota, about 0.4 cents per repository of eight sessions, and leaves its counts in `~/.saturn/agent/repositories/saturn-bench-experience-*`.
