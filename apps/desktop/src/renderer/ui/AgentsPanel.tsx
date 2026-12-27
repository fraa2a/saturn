/** The agents of a conversation: a map of them in orbit, a list by who runs them, and each one's own conversation. */

import { type CSSProperties, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { AgentLogEntry } from "../../shared/api.ts";
import { formatTokens } from "../lib/format.ts";
import { request } from "../lib/shell.ts";
import { type Agent, type AgentGroup, groupAgents } from "../state/agents.ts";
import { attempt, openTab, useApp, watchAgent } from "../state/app.ts";
import { type Conversation, stripAnsi } from "../state/conversation.ts";
import { AgentState, AgentTime, STATE_NAMES } from "./AgentState.tsx";
import { cn, field, GroupLabel, inkButton } from "./elements/surfaces.tsx";
import { TaskCard } from "./elements/task-card.tsx";
import { TerminalOutput } from "./elements/terminal-block.tsx";
import { Icon } from "./Icon.tsx";
import { Markdown } from "./Markdown.tsx";

export function AgentsPanel({ conversation, agentId }: { conversation: Conversation; agentId?: string }) {
	const { items, agents, workingSince } = conversation;
	// biome-ignore lint/correctness/useExhaustiveDependencies: nothing else in the conversation tells of agents
	const groups = useMemo(() => groupAgents(conversation), [items, agents, workingSince]);
	const open = (id?: string) => openTab(conversation.key, { kind: "agents", agentId: id });
	const chosen = groups
		.flatMap((group) => group.agents)
		.find(({ id, toolCallId }) => (toolCallId ?? id) === agentId || id === agentId);
	if (chosen) return <AgentDetails key={chosen.id} agent={chosen} onBack={() => open()} />;
	if (groups.length === 0) {
		return (
			<div className="panel-empty">
				<Icon name="spinner-planet" size={28} />
				<p>No agents yet. Those that Claude or an AgentMesh run start here appear as they begin.</p>
			</div>
		);
	}
	return (
		<div className="panel-scroll">
			<OrbitMap groups={groups} onOpen={open} />
			{groups.map((group) => (
				<section className="agent-group" key={group.id} aria-label={group.name}>
					<h2>
						{group.name}
						<GroupLabel>{describeGroup(group)}</GroupLabel>
					</h2>
					{group.agents.map((agent) => (
						<TaskCard
							key={agent.id}
							icon={<AgentState status={agent.status} />}
							label={agent.title}
							meta={
								[agent.role, agent.model ?? agent.provider].filter(Boolean).join(", ") ||
								(agent.kind === "command" ? "command" : undefined)
							}
							elapsed={<AgentTime agent={agent} />}
							activity={agent.status === "running" ? agent.activity : undefined}
							error={agent.error}
							onOpen={() => open(agent.id)}
						/>
					))}
				</section>
			))}
		</div>
	);
}

function describeGroup({ agents }: AgentGroup): string {
	const working = agents.filter(({ status }) => status === "running").length;
	return working > 0 ? `${working} of ${agents.length} working` : String(agents.length);
}

// The map

const FIRST_ORBIT = 30;
const LAST_ORBIT = 46;

/** One orbit for each group, one moon for each agent. Those that work move. */
function OrbitMap({ groups, onOpen }: { groups: AgentGroup[]; onOpen: (id: string) => void }) {
	const gap = groups.length > 1 ? (LAST_ORBIT - FIRST_ORBIT) / (groups.length - 1) : 0;
	return (
		<div className="orbit-map">
			<div className="orbit-plane">
				<span className="planet" />
				{groups.map((group, index) => {
					const radius = groups.length > 1 ? FIRST_ORBIT + gap * index : 40;
					return (
						<div className="orbit-path" key={group.id} style={{ "--radius": `${radius}%` } as CSSProperties}>
							{group.agents.map((agent, place) => (
								<button
									type="button"
									className="orbit-moon"
									key={agent.id}
									data-status={agent.status}
									style={{ "--place": (place + index * 0.4) / group.agents.length } as CSSProperties}
									title={`${agent.title}: ${STATE_NAMES[agent.status].toLowerCase()}`}
									aria-label={agent.title}
									// The list below has the same agents.
									tabIndex={-1}
									onClick={() => onOpen(agent.id)}
								/>
							))}
						</div>
					);
				})}
			</div>
		</div>
	);
}

// One agent

function AgentDetails({ agent, onBack }: { agent: Agent; onBack: () => void }) {
	const { title, status, role, model, provider, effort, tokens, contextWindow, error } = agent;
	const facts = [
		role,
		[model ?? provider, effort].filter(Boolean).join(" "),
		tokens !== undefined &&
			`${formatTokens(tokens)}${contextWindow ? ` of ${formatTokens(contextWindow)}` : ""} tokens`,
	].filter(Boolean);
	return (
		<div className="agent-details">
			<header>
				<button type="button" className="icon-button" title="All agents" aria-label="All agents" onClick={onBack}>
					<Icon name="arrow-left" />
				</button>
				<div>
					<h2>{title}</h2>
					<p>
						<AgentState status={status} />
						{STATE_NAMES[status]}
						<AgentTime agent={agent} />
					</p>
				</div>
				{agent.isMesh && status === "running" && (
					<button
						type="button"
						className="button"
						onClick={() => void attempt(request("stopMeshAgent", agent.id))}
					>
						Stop
					</button>
				)}
			</header>
			{facts.length > 0 && <p className="agent-facts">{facts.join(" \u00b7 ")}</p>}
			{error && <p className="agent-error">{error}</p>}
			{agent.isMesh ? <MeshConversation agent={agent} /> : <OwnConversation agent={agent} />}
		</div>
	);
}

/** What the model asked its agent and what came back. */
function OwnConversation({ agent: { prompt, report, status, activity } }: { agent: Agent }) {
	return (
		<div className="panel-scroll agent-log">
			{prompt && (
				<div className="log-ask">
					<Markdown text={prompt} />
				</div>
			)}
			{status === "running" && activity && <p className="log-tool code">{activity}</p>}
			{report && <Markdown text={report} />}
			{!prompt && !report && !activity && <p className="panel-empty">It has not said anything yet.</p>}
		</div>
	);
}

function MeshConversation({ agent }: { agent: Agent }) {
	const { id, status } = agent;
	const log = useApp((state) => state.agentLog);
	const scroller = useRef<HTMLDivElement>(null);
	const follows = useRef(true);
	const entries = log?.id === id ? log.entries : [];
	useEffect(() => watchAgent(id), [id]);
	// biome-ignore lint/correctness/useExhaustiveDependencies: new lines are the reason to scroll
	useLayoutEffect(() => {
		const element = scroller.current!;
		if (follows.current) element.scrollTop = element.scrollHeight;
	}, [entries]);
	return (
		<>
			<div
				ref={scroller}
				className="panel-scroll agent-log"
				onScroll={({ currentTarget: { scrollTop, scrollHeight, clientHeight } }) => {
					follows.current = scrollHeight - scrollTop - clientHeight < 60;
				}}
			>
				{entries.length === 0 && (
					<p className="panel-empty">
						{status === "waiting" ? "It has not started yet." : "Reading its conversation"}
					</p>
				)}
				{entries.map((entry) => (
					<LogLine key={entry.n} entry={entry} />
				))}
			</div>
			<MessageBox agent={agent} />
		</>
	);
}

/** Longer results are read in the agent's own files. */
const MAX_RESULT = 600;

function LogLine({ entry: { kind, text, ok } }: { entry: AgentLogEntry }) {
	switch (kind) {
		case "user":
			return (
				<div className="log-ask">
					<Markdown text={text} />
				</div>
			);
		case "assistant":
			return <Markdown text={text} />;
		case "tool":
			return ok === null ? (
				<p className="log-tool code">{stripAnsi(text)}</p>
			) : (
				<TerminalOutput
					text={text.slice(0, MAX_RESULT)}
					className={cn(field, "mt-2 mb-3.5 max-h-33 rounded-2xl font-mono text-[12.5px]", !ok && "text-red-400")}
				/>
			);
		case "notice":
		case "error":
			return (
				<p className="notice" data-tone={kind === "error" ? "error" : "info"}>
					{text}
				</p>
			);
	}
}

function MessageBox({ agent: { id, title, status } }: { agent: Agent }) {
	const [text, setText] = useState("");
	const [isSending, setIsSending] = useState(false);
	if (status === "waiting") return null;
	const submit = async () => {
		if (!text.trim() || isSending) return;
		setIsSending(true);
		const sent = await attempt(request("messageMeshAgent", id, text.trim()).then(() => true));
		setIsSending(false);
		if (sent) setText("");
	};
	return (
		<form
			className="agent-message"
			onSubmit={(event) => {
				event.preventDefault();
				void submit();
			}}
		>
			<input
				className="field"
				aria-label={`Message to ${title}`}
				placeholder={status === "running" ? "Tell it something for its next step" : "Continue with this agent"}
				value={text}
				onChange={(event) => setText(event.target.value)}
			/>
			<button
				type="submit"
				className={cn(inkButton, "grid size-8 shrink-0 place-items-center rounded-full")}
				aria-label="Send"
				title="Send"
				disabled={!text.trim() || isSending}
			>
				<Icon name="arrow-up" size={17} />
			</button>
		</form>
	);
}
