/** One turn: the user's message as its heading, then the work and the words in the order they came. */

import { memo } from "react";
import { formatDuration, shortPath } from "../lib/format.ts";
import { countChanges, labelStep, tallySteps } from "../lib/steps.ts";
import { isAgentTool } from "../state/agents.ts";
import { forkFrom, openTab, send, useApp } from "../state/app.ts";
import type { Conversation } from "../state/conversation.ts";
import { answerOf, type Block, type Step, type Turn } from "../state/turns.ts";
import { AgentState, AgentTime } from "./AgentState.tsx";
import { Elapsed } from "./Duration.tsx";
import { GuardrailNotice } from "./elements/guardrail-notice.tsx";
import { CopyButton, MessageAction } from "./elements/message-actions.tsx";
import { MessageQueue } from "./elements/message-queue.tsx";
import { TaskCard } from "./elements/task-card.tsx";
import { ThinkingIndicator } from "./elements/thinking-indicator.tsx";
import { type TimelineStat, type TimelineStep, ToolTimeline } from "./elements/tool-timeline.tsx";
import { Icon } from "./Icon.tsx";
import { Markdown } from "./Markdown.tsx";

/** Steps shown one by one while the agent works. Those before them join the summary. */
const LIVE_STEPS = 6;
/** A finished stretch of work this short needs no summary. */
const FEW_STEPS = 3;

interface TurnViewProps {
	turn: Turn;
	conversationKey: string;
	cwd: string;
	isLast: boolean;
	isLive: boolean;
	canFork: boolean;
}

export const TurnView = memo(function TurnView(props: TurnViewProps) {
	const { turn, conversationKey, cwd, isLast, isLive, canFork } = props;
	const { user, blocks } = turn;
	const answer = isLive ? "" : answerOf(turn);
	const sendAgain = () => {
		if (!user) return;
		const text = [...user.skills.map((skill) => `$${skill}`), user.text].join(" ").trim();
		void send(conversationKey, text, user.images);
	};
	return (
		<article className="turn" id={turn.id} data-live={isLive}>
			{user && (
				<header className="ask" data-long={user.text.length > 320}>
					{user.images.length > 0 && (
						<div className="ask-images">
							{user.images.map((image) => (
								<img
									key={image.data.slice(-64)}
									src={`data:${image.mimeType};base64,${image.data}`}
									alt="Attached"
								/>
							))}
						</div>
					)}
					{(user.text || user.skills.length > 0) && (
						<p>
							{user.skills.map((skill) => (
								<span className="skill" key={skill}>
									${skill}
								</span>
							))}
							{user.text}
						</p>
					)}
					<div className="ask-actions">
						<time dateTime={new Date(user.sentAt).toISOString()}>{formatTime(user.sentAt)}</time>
						<CopyButton text={user.text} label="Copy message" />
						{user.entryId && (
							<MessageAction
								label="Edit in a new conversation"
								icon="pencil"
								disabled={!canFork}
								onClick={() => void forkFrom(conversationKey, user.entryId!)}
							/>
						)}
					</div>
				</header>
			)}
			{blocks.map((block, index) => (
				<BlockView
					key={block.id}
					block={block}
					conversationKey={conversationKey}
					cwd={cwd}
					isLive={isLive && index === blocks.length - 1}
					onSendAgain={isLast && canFork ? sendAgain : undefined}
				/>
			))}
			{answer && (
				<div className="answer-actions">
					<CopyButton text={answer} label="Copy answer" />
				</div>
			)}
		</article>
	);
});

function formatTime(time: number): string {
	const date = new Date(time);
	const isToday = date.toDateString() === new Date().toDateString();
	return date.toLocaleString("en", {
		...(!isToday && { month: "short", day: "numeric" }),
		hour: "2-digit",
		minute: "2-digit",
		hourCycle: "h23",
	});
}

interface BlockViewProps {
	block: Block;
	conversationKey: string;
	cwd: string;
	isLive: boolean;
	/** Present when the message of this turn can be sent once more. */
	onSendAgain?: () => void;
}

function BlockView({ block, conversationKey, cwd, isLive, onSendAgain }: BlockViewProps) {
	switch (block.kind) {
		case "text":
			return <Markdown text={block.text} />;
		case "notice":
			return (
				<div className="notice" data-tone={block.tone} title={block.detail}>
					{block.tone === "error" && <Icon name="exclamation-triangle" />}
					{block.tone === "error" ? <span>{block.text}</span> : <Markdown text={block.text} />}
				</div>
			);
		case "refused":
			return (
				<GuardrailNotice
					title="Not sent"
					policy="Claude Code hook"
					explanation={block.reason}
					actions={
						onSendAgain && (
							<button type="button" className="button" onClick={onSendAgain}>
								Send again
							</button>
						)
					}
				/>
			);
		case "work":
			return <WorkView block={block} conversationKey={conversationKey} cwd={cwd} isLive={isLive} />;
	}
}

type Work = Extract<Block, { kind: "work" }>;

/** Work stays where it happened: agents and the last steps on lines of their own, the others counted on one. */
function WorkView({ block, conversationKey, cwd, isLive }: Omit<BlockViewProps, "block"> & { block: Work }) {
	const agents = block.steps.filter(isAgentStep);
	const steps: Step[] = block.steps.filter((step) => !isAgentStep(step));
	const shown = isLive ? LIVE_STEPS : steps.length <= FEW_STEPS ? FEW_STEPS : 0;
	const counted = steps.slice(0, Math.max(0, steps.length - shown));
	const isCollapsed = !isLive && counted.length > 0;
	return (
		<div className="my-3 flex flex-col gap-2.5">
			{steps.length > 0 && (
				<ToolTimeline
					label={counted.length > 0 ? tallySteps(counted) : undefined}
					duration={isCollapsed ? formatDuration(block.endedAt - block.startedAt) : undefined}
					failed={counted.filter((step) => step.kind === "tool" && step.state === "failed").length}
					steps={steps.slice(counted.length).map((step) => describeStep(step, cwd))}
					stats={isCollapsed ? sumChanges(steps, cwd) : []}
					onOpen={(stepId) => openTab(conversationKey, { kind: "work", workId: block.id, stepId })}
				/>
			)}
			{agents.map((step) => (
				<AgentCard key={step.id} step={step} conversationKey={conversationKey} cwd={cwd} />
			))}
		</div>
	);
}

type ToolStep = Extract<Step, { kind: "tool" }>;

function isAgentStep(step: Step): step is ToolStep {
	return step.kind === "tool" && isAgentTool(step.name);
}

export function describeStep(step: Step, cwd: string): TimelineStep {
	const { icon, verb, target, code } = labelStep(step, cwd);
	return { id: step.id, icon, verb, target, isCode: code, state: step.kind === "tool" ? step.state : "done" };
}

/** The files a stretch of work changed, each once. */
function sumChanges(steps: Step[], cwd: string): TimelineStat[] {
	const stats = new Map<string, TimelineStat>();
	for (const step of steps) {
		const changes = countChanges(step);
		if (step.kind !== "tool" || !changes) continue;
		const path = step.args.path ?? step.args.file_path;
		if (typeof path !== "string") continue;
		const file = shortPath(path, cwd);
		const known = stats.get(file);
		stats.set(file, {
			file,
			additions: (known?.additions ?? 0) + changes.additions,
			deletions: (known?.deletions ?? 0) + changes.deletions,
		});
	}
	return [...stats.values()];
}

function AgentCard({ step, conversationKey, cwd }: { step: ToolStep; conversationKey: string; cwd: string }) {
	const agent = useApp((state) =>
		Object.values(state.open[conversationKey]?.agents ?? {})
			.flat()
			.find(({ toolCallId }) => toolCallId === step.id),
	);
	const status = agent?.status ?? step.state;
	return (
		<TaskCard
			icon={<AgentState status={status} />}
			label={agent?.title ?? labelStep(step, cwd).target ?? "Agent"}
			meta={agent?.model ?? agent?.provider}
			elapsed={agent && <AgentTime agent={agent} />}
			activity={status === "running" ? agent?.activity : undefined}
			error={status === "failed" ? (agent?.error ?? "Failed") : undefined}
			onOpen={() => openTab(conversationKey, { kind: "agents", agentId: agent?.id ?? step.id })}
		/>
	);
}

/** What happens now, under the last message: thinking, waiting messages and what extensions report. */
export function LiveStatus({ conversation, turn }: { conversation: Conversation; turn?: Turn }) {
	const { workingSince, activity, queue, widgets, sending, agent } = conversation;
	const lastBlock = turn?.blocks.at(-1);
	const isRunning =
		lastBlock?.kind === "work" && lastBlock.steps.some((step) => step.kind === "tool" && step.state === "running");
	const isWriting = conversation.streaming !== undefined && lastBlock?.kind === "text";
	const isBusy = (workingSince !== undefined && !isRunning && !isWriting) || sending !== undefined;
	const queued = [...queue.steering, ...queue.followUp];
	return (
		<div className="live-status" aria-live="polite">
			{Object.entries(widgets).map(([name, lines]) => (
				<div className="widget" key={name}>
					{lines.join("\n")}
				</div>
			))}
			{isBusy && (
				<ThinkingIndicator
					icon={<AgentState status="running" />}
					label={agent.kind === "starting" ? "Starting" : activity ? ACTIVITIES[activity] : "Thinking"}
					elapsed={workingSince !== undefined && <Elapsed since={workingSince} />}
				/>
			)}
			{queued.length > 0 && <MessageQueue queued={queued} />}
		</div>
	);
}

const ACTIVITIES: Record<NonNullable<Conversation["activity"]>, string> = {
	compacting: "Summarizing earlier messages",
	retrying: "The provider is busy, trying again",
};
