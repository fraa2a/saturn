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

- **Only the way to start a program is kept**, never its arguments or output. A command counts only when its exit code is certainly the program's: not in a pipe, not before `;`, not with variables set in front of it.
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
