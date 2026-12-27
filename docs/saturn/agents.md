# Agents Panel and /agentmesh

`/agents` opens a panel over the chat showing [AgentMesh](https://github.com/fraa2a/AgentMesh) runs and their agents: state, title, provider and program, model, elapsed time, context usage and current activity. Agents at work and open runs are listed first.

## Commands

- `/agents`: open the AgentMesh panel listing runs and their agents.
- `/agentmesh [request]`: with a request, expands the installed `agentmesh` skill (from `~/.agents/skills` or another configured skill folder) in Saturn's current conversation. Without a request, opens the panel focused on open runs. If AgentMesh or the `agentmesh` skill is missing, Saturn shows a one-line notice with where to install it.

## Keys

- `Up` / `Down` (or `PageUp` / `PageDown`): move selection in the list, or scroll an open conversation without being pulled back to the bottom while reading.
- `Enter`: open the selected agent's live conversation, or send the typed message with `agentmesh agent say`. If sending fails, the typed text stays in the input and the reason is shown.
- `Ctrl+X` (`app.agents.interrupt` in `keybindings.json`): interrupt the selected or open agent after a confirmation inside the panel.
- `Escape`: cancel a confirmation, return from a conversation to the list, or close the panel.

## Background status and run wake notices

While agents are working and either the panel is open or this Saturn session is leading an AgentMesh run (after `agentmesh run start` or `agentmesh run attach` ran from its shell or from Claude Code's), one quiet line above the editor shows how many agents are working and what the busiest one is doing. It disappears when none are working. Saturn only runs `agentmesh feed` while the panel is open or a run led by the session is open, so startup is unaffected.

A session opened again takes its open run up where it was. In the app, the agents of the run are in the side panel, next to those Claude starts: each opens with its live conversation, a box to write to it and a button to stop it.

While a run led by this Saturn session is open:

- The system prompt includes a one-line note telling the model not to block on `agentmesh run wait`.
- When one or more agents of that run finish a turn, Saturn sends one short notice naming each agent, its state (`idle`, `failed`, or `interrupted`) and the `agentmesh agent result <id>` command to read its result, without including untrusted agent text.
- If Saturn is idle, the notice wakes the model; if Saturn is already working, it is queued politely as a follow-up. Each ended turn notifies once, old ends from before attach or restart are ignored, and agents that end together are batched into a single notice.

## Map of the code

After a `git commit` from its shell, Saturn runs `agentmesh brain map refresh --background`. AgentMesh then updates its map of the project's code, which `agentmesh brain where "<feature>"` searches. The command returns at once and does nothing in folders AgentMesh does not know.
