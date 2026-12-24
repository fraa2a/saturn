# Agents Panel, Direct Chat and /agentmesh

`/agents` opens a panel over the chat showing [AgentMesh](https://github.com/fraa2a/AgentMesh) runs, their agents, and direct chats: state, title, provider and program, model, elapsed time, context usage and current activity. Active groups and open runs are listed first, and direct chats appear in their own `Chats` group where they can be resumed.

## Commands

- `/agents`: open the AgentMesh panel listing runs, agents and `Chats`.
- `/chat [claude|codex|antigravity] [first message]`: start a direct chat with Claude Code, Codex or Antigravity in the current folder without touching Saturn's own conversation or model.
  - Without a provider, a picker inside the panel lists available programs with the reason beside any program that is not ready, then lets you choose a model (with the program's own default first), then opens the conversation view to type your first message.
  - With a provider and a first message, the conversation opens right away and streams live. If starting fails, your text stays in the input alongside the error reason.
  - The conversation view always displays which program is answering.
- `/agentmesh [request]`: with a request, expands the installed `agentmesh` skill (from `~/.agents/skills` or another configured skill folder) in Saturn's current conversation. Without a request, opens the panel focused on open runs. If AgentMesh or the `agentmesh` skill is missing, Saturn shows a one-line notice with where to install it.

## Keys

- `Up` / `Down` (or `PageUp` / `PageDown`): move selection in the list or chat picker, or scroll an open conversation without being pulled back to the bottom while reading.
- `Enter`: pick a program or model, open the selected agent or chat, or send the typed message with `agentmesh chat start` / `agentmesh agent say`. If starting or sending fails, the typed text stays in the input and the reason is shown.
- `Ctrl+X` (`app.agents.interrupt` in `keybindings.json`): interrupt the selected or open agent or chat after a confirmation inside the panel.
- `Escape`: cancel a confirmation, step back in the chat picker, return from a conversation to the list, or close the panel.

## Background status and run wake notices

While agents are working and either the panel is open or this Saturn session is leading an AgentMesh run (after `agentmesh run start` or `agentmesh run attach` ran from its shell), one quiet line above the editor shows how many agents are working and what the busiest one is doing. It disappears when none are working. Saturn only runs `agentmesh feed` while the panel is open or a run led by the session is open, so startup is unaffected.

While a run led by this Saturn session is open:

- The system prompt includes a one-line note telling the model not to block on `agentmesh run wait`.
- When one or more agents of that run finish a turn, Saturn sends one short notice naming each agent, its state (`idle`, `failed`, or `interrupted`) and the `agentmesh agent log <id>` command to read its result, without including untrusted agent text.
- If Saturn is idle, the notice wakes the model; if Saturn is already working, it is queued politely as a follow-up. Each ended turn notifies once, old ends from before attach or restart are ignored, and agents that end together are batched into a single notice.
