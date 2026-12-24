# Agents Panel

`/agents` opens a panel over the chat showing [AgentMesh](https://github.com/fraa2a/AgentMesh) runs and their agents: state, title, provider and program, model, elapsed time, context usage and current activity. Agents at work are listed first.

## Keys

- `Up` / `Down` (or `PageUp` / `PageDown`): move selection in the list, or scroll an open conversation without being pulled back to the bottom while reading.
- `Enter`: open the selected agent's live conversation, or send the typed message with `agentmesh agent say`. If sending fails, the typed text stays in the input and the reason is shown.
- `Ctrl+X` (`app.agents.interrupt` in `keybindings.json`): interrupt the selected or open agent after a confirmation inside the panel.
- `Escape`: cancel a confirmation, return from a conversation to the list, or close the panel.

## Background status

While agents are working and either the panel is open or this Saturn session is leading an AgentMesh run, one quiet line above the editor shows how many agents are working and what the busiest one is doing. It disappears when none are working. Saturn only runs `agentmesh feed` while the panel is open or a run led by the session is open, so startup is unaffected.
