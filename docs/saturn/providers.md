# Providers in Saturn

Saturn offers Pi's providers with two exceptions: the Claude account and the Google AI Ultra sign-ins are off. The rules live in one file, `packages/coding-agent/src/core/saturn-provider-policy.ts`.

Sources were read on 2026-12-24. No sign-in was tried with a real account.

## Account sign-ins

| Provider | Sign-in | OAuth client owner | Identity sent | Permitted for a fork | In Saturn | Real sign-in |
|---|---|---|---|---|---|---|
| Anthropic (`anthropic`) | Claude Pro/Max, browser | Anthropic (Claude Code) | Pi's code imitates Claude Code | No [1] | Off, stored tokens ignored. API key works | Not tested |
| Google AI Ultra (`google-ai-ultra`) | Browser | Pi, approved by Google for Pi only | None, provider removed | No [2] | Off until Saturn has its own client | Not tested |
| OpenAI (`openai`) | Sign in with ChatGPT, browser | Issued to each installation at sign-in | `Saturn` as agent name, `saturn/<version>` | Yes [3] | On | Not tested |
| OpenAI Codex (`openai-codex`) | ChatGPT, browser or device code | OpenAI (Codex) | `originator: pi`, `pi/<version>` | Unclear [4] | On, Pi's name kept | Not tested |
| GitHub Copilot (`github-copilot`) | Device code | GitHub (Copilot in VS Code) | `GitHubCopilotChat/0.35.0`, VS Code headers | Unclear [5] | On, headers kept | Not tested |
| Kimi Code (`kimi-coding`) | Device code | Not stated in the code | `saturn/<version>` | Unclear [6] | On | Not tested |
| Meta Muse (`meta`) | Device code | Meta (Muse Code CLI) | `pi/<version>` | Unclear [7] | On, Pi's name kept | Not tested |
| SuperGrok or X Premium (`xai`) | Device code | Not stated in the code; the scope names Grok CLI | `pi/<version>` | Unclear [8] | On, Pi's name kept | Not tested |
| OpenRouter (`openrouter`) | Browser | None needed | `saturn/<version>`, Saturn's title and repository | Yes [9] | On | Not tested |
| Radius (`radius`) | Browser or device code | Earendil (`pi-gateway`) | `pi/<version> ... pi-coding-agent` | Service: yes. Pi's client id: unclear [10] | On, Pi's name kept | Not tested |

Sources:

1. [Claude Code legal and compliance](https://code.claude.com/docs/en/legal-and-compliance.md), no date: third-party developers may not offer Claude.ai login or route requests through plan credentials.
2. [Google AI plan in other apps](https://aistudio.google.com/docs/google-ai-plan-in-other-apps), pilot through 2027-01-09: only the listed apps, and Pi is one of them. The forks section of Pi's [README](../../README.md) says forks must register their own client. How to apply: not found.
3. [ChatGPT plan usage for open-source apps](https://developers.openai.com/siwc/token-sharing-open-source.md) and [its sign-in guide](https://developers.openai.com/siwc/token-sharing-open-source/sign-in.md), no date: for open-source and locally hosted apps, which register themselves under their actual name.
4. A rule on using Codex's client in other apps: not found in [OpenAI's authentication page](https://learn.chatgpt.com/docs/auth). A [Pi issue](https://github.com/earendil-works/pi/issues/1828) (2026-03-05) reports that the service refused some `originator` values. "Sign in with ChatGPT" is the documented way.
5. GitHub announced support for [OpenCode](https://blog.github.com/changelog/2026-01-16-github-copilot-now-supports-opencode/) (2026-01-16), with no word on other agents. Its [Copilot SDK guide](https://docs.github.com/en/copilot/how-tos/copilot-sdk/set-up-copilot-sdk/github-oauth) has each app create its own OAuth app.
6. [Kimi Code docs](https://www.kimi.com/code/docs/en/), no date: third-party tools connect with an API key and must keep their real `User-Agent`; changing it can suspend the membership. Account sign-in from other tools: not found. Saturn therefore sends its own name.
7. Rules on using a Muse Code plan in other tools: not found. The [plans announcement](https://dev.meta.ai/resources/blog/muse-code-new-plans-and-features/) (2026-08-31) does not mention them.
8. xAI announced plan use in [OpenCode](https://grok.com/news/grok-opencode) (2026-05-21) and says more open-source agents are coming. Rules for other apps: not found.
9. [OpenRouter OAuth](https://openrouter.ai/docs/guides/overview/auth/oauth) and [app attribution](https://openrouter.ai/docs/app-attribution), no date: the flow uses no client id, and each app sends its own address and title.
10. [Radius terms](https://radius.earendil.com/terms), section 1.4, version 2026-12-21: the service may be built into your own products, including AI agents. Whether a fork may sign in with Pi's client id: not found.

## API keys

Every API key provider of Pi stays available, Anthropic and Google Gemini included. Saturn sends `saturn/<version>` as `User-Agent`, except to `xai`, `meta` and Radius, which keep Pi's. Where a provider reads an app name (OpenRouter, NVIDIA, OpenCode), it gets Saturn's.

A Claude account token is ignored in `auth.json`, in `ANTHROPIC_OAUTH_TOKEN`, in `ANTHROPIC_AUTH_TOKEN` and in an API key field of the `anthropic` provider. `ANTHROPIC_AUTH_TOKEN` still works with a gateway's token. `/logout` removes an ignored token.

## Claude Code (`claude-code`)

When the official `claude` CLI is installed on `PATH`, Saturn exposes Claude Code under provider `claude-code` ("Claude Code") with the aliases `opus`, `sonnet`, and `haiku` (plus any additional models that Claude Code itself reports via `supportedModels()`).

How it works:

- Saturn drives the unmodified `claude` program found on `PATH` through the official `@anthropic-ai/claude-agent-sdk` (`pathToClaudeCodeExecutable` always points to the user's installed `claude`), using Claude Code's own `claude_code` system prompt preset, `claude_code` tools preset, and `settingSources: ["user", "project", "local"]`.
- The SDK is loaded lazily only when a Claude Code model is selected or used (or when `saturn auth check --provider claude-code` runs), never at Saturn startup. Its optional platform binary packages (`@anthropic-ai/claude-agent-sdk-*`) are omitted from Saturn's install lock because Saturn always runs the user's own `claude` binary (for a direct global npm install, pass `--omit=optional`). The SDK stays external to Saturn's bundle and is never copied into bundled output.
- Claude Code runs with its own sign-in, its own system prompt, its own tools, and its own settings and permission rules. Sign-in status is checked through the SDK's `accountInfo()` only to know whether an account is signed in; when signed out, Saturn tells you to sign in directly by running `claude`.
- Text and thinking stream as they arrive (`includePartialMessages: true`). Thinking level maps to `effort` (`low`, `medium`, `high`, `xhigh`, `max`). Prompt images are sent as base64 image blocks. Escape interrupts the running turn via `interrupt()`.
- Each step of Claude Code is a turn of Saturn: its tool calls show while they run and are saved with their results, so later models can read what Claude did. Saturn never executes these calls itself, it waits for the results that Claude Code reports.
- The `claude` process stays open between the steps of a turn, so a message sent while Claude works reaches it at its next step. It also stays open while a background agent or command runs. When that ends and Claude Code goes on by itself, Saturn starts a turn for it.
- Subagents and background commands are reported with `ctx.ui.setAgents()`. Those that ended are saved in the session file (`claude-code-agent` entries).
- When a `UserPromptSubmit` hook refuses a prompt, the turn ends with `Not sent: ` and the reason of the hook. The Claude Code session stays as it was, and the prompt can be sent again.
- When Claude Code asks for tool approval through `canUseTool`, Saturn shows an Allow/Deny dialog and returns the answer. The questions of `AskUserQuestion` open as dialogs too. In non-interactive modes without a dialog, prompts are denied and refusals point to Claude Code's `/permissions` or `~/.claude/settings.json`.
- Results of Claude Code's shell, search and MCP tools pass through [Saturn's output filters](compression.md#claude-code) with the SDK's `PostToolUse` hook.
- Consecutive turns resume the same Claude Code session (`resume` and `resumeSessionAt`), with the link and assistant message UUID saved in Saturn's session file. Switching to Claude mid-conversation passes Saturn's earlier messages once as context. Navigating `/tree`, forking, compacting, aborting, or switching away and back starts a fresh Claude Code session with the current branch's context rather than resuming a diverged session.
- Saturn's own small requests on a Claude Code model (compaction and branch summaries) run a standalone SDK call without tools (`tools: []`) and without saving a session (`persistSession: false`).
- Token usage is reported to Saturn's footer. Dollar cost is not shown because Claude Code runs on your plan.

What it does not do:

- It never reads, copies, stores, or passes Claude account credentials or tokens, never calls Anthropic's API with plan tokens, and never imitates Claude Code.
- It never passes `bypassPermissions`, `allowDangerouslySkipPermissions`, or other permission-bypass flags, and does not change Claude Code's settings.
- It does not turn off Claude Code's tools to run Saturn's own tools or extension tools during a Claude Code turn, and does not replace Claude Code's system prompt.

## What works with only one account

| You have only | In Saturn's own chat | Needs a later phase |
|---|---|---|
| Claude | Claude models through your own installed Claude Code (`claude-code`), or with an Anthropic API key billed per use | Nothing |
| Gemini | Gemini models with a Gemini API key. A Google plan alone gives no model here | The plan, through `agy` |
| ChatGPT | OpenAI models on an eligible plan, with Sign in with ChatGPT or Codex | Nothing |

No provider is required. At startup Saturn takes the saved default model if its provider is connected, otherwise a model of a connected provider, and says so. After `/logout` of the provider in use it switches to a connected one. With none it points to `/login`.

## Plugins

A plugin that brings its own sign-in for a provider is not touched by these rules.
