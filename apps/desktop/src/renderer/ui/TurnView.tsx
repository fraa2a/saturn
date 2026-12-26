import { Check, ChevronRight, CircleAlert, Copy, Split } from "lucide-react";
import { memo, useEffect, useState } from "react";
import { formatDuration } from "../lib/format.ts";
import { labelStep } from "../lib/steps.ts";
import { forkFrom, openTab } from "../state/app.ts";
import type { Conversation } from "../state/conversation.ts";
import { answerOf, type Block, type Step, type Turn } from "../state/turns.ts";
import { Markdown } from "./Markdown.tsx";
import { StepIcon } from "./StepIcon.tsx";

/** Steps shown while the agent works. The side panel has them all. */
const LIVE_STEPS = 4;

interface TurnViewProps {
	turn: Turn;
	conversationKey: string;
	cwd: string;
	isLive: boolean;
	canFork: boolean;
}

export const TurnView = memo(function TurnView({ turn, conversationKey, cwd, isLive, canFork }: TurnViewProps) {
	const { user, blocks } = turn;
	const answer = isLive ? "" : answerOf(turn);
	return (
		<article className="turn" id={turn.id} data-live={isLive}>
			{user && (
				<div className="user-message">
					{user.images.length > 0 && (
						<div className="user-images">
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
						<div className="bubble">
							{user.skills.map((skill) => (
								<span className="skill" key={skill}>
									${skill}
								</span>
							))}
							{user.text}
						</div>
					)}
					<div className="message-actions">
						<CopyButton text={user.text} label="Copy message" />
						{user.entryId && (
							<button
								type="button"
								className="icon-button"
								title="Edit in a new conversation"
								aria-label="Edit in a new conversation"
								disabled={!canFork}
								onClick={() => void forkFrom(conversationKey, user.entryId!)}
							>
								<Split size={15} />
							</button>
						)}
					</div>
				</div>
			)}
			{blocks.map((block, index) => (
				<BlockView
					key={block.id}
					block={block}
					conversationKey={conversationKey}
					cwd={cwd}
					isLive={isLive && index === blocks.length - 1}
				/>
			))}
			{answer && (
				<div className="message-actions">
					<CopyButton text={answer} label="Copy answer" />
					<time dateTime={new Date(turn.endedAt).toISOString()}>{formatTime(turn.endedAt)}</time>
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
}

function BlockView({ block, conversationKey, cwd, isLive }: BlockViewProps) {
	switch (block.kind) {
		case "text":
			return <Markdown text={block.text} />;
		case "notice":
			return (
				<div className="notice" data-tone={block.tone} title={block.detail}>
					{block.tone === "error" && <CircleAlert size={15} />}
					{block.tone === "error" ? <span>{block.text}</span> : <Markdown text={block.text} />}
				</div>
			);
		case "work":
			return isLive ? (
				<LiveWork block={block} conversationKey={conversationKey} cwd={cwd} />
			) : (
				<button
					type="button"
					className="work-line"
					onClick={() => openTab(conversationKey, { kind: "work", workId: block.id })}
				>
					{summarizeWork(block)}
					<ChevronRight size={14} />
				</button>
			);
	}
}

type Work = Extract<Block, { kind: "work" }>;

function summarizeWork({ steps, startedAt, endedAt }: Work): string {
	const failed = steps.filter((step) => step.kind === "tool" && step.state === "failed").length;
	const onlyThought = steps.every((step) => step.kind === "thought");
	const [only] = steps;
	if (steps.length === 1 && only?.kind === "command") return `Ran ${only.command}`;
	const summary = `${onlyThought ? "Thought" : "Worked"} for ${formatDuration(endedAt - startedAt)}`;
	return failed > 0 ? `${summary}, ${failed} ${failed === 1 ? "step" : "steps"} failed` : summary;
}

function LiveWork({ block, conversationKey, cwd }: { block: Work; conversationKey: string; cwd: string }) {
	const earlier = block.steps.length - LIVE_STEPS;
	const openStep = (stepId?: string) => openTab(conversationKey, { kind: "work", workId: block.id, stepId });
	return (
		<div className="live-work">
			{earlier > 0 && (
				<button type="button" className="work-line" onClick={() => openStep()}>
					{earlier} earlier {earlier === 1 ? "step" : "steps"}
					<ChevronRight size={14} />
				</button>
			)}
			{block.steps.slice(-LIVE_STEPS).map((step) => (
				<button type="button" className="work-line" key={step.id} onClick={() => openStep(step.id)}>
					<StepLine step={step} cwd={cwd} />
				</button>
			))}
		</div>
	);
}

export function StepLine({ step, cwd }: { step: Step; cwd: string }) {
	const { verb, target, code } = labelStep(step, cwd);
	const state = step.kind === "tool" ? step.state : "done";
	return (
		<span className="step-line" data-state={state}>
			<StepIcon step={step} />
			<span className="step-verb">{verb}</span>
			{target && <span className={code ? "step-target code" : "step-target"}>{target}</span>}
		</span>
	);
}

/** What happens now, under the last message: thinking, waiting messages and what extensions report. */
export function LiveStatus({ conversation, turn }: { conversation: Conversation; turn?: Turn }) {
	const { workingSince, activity, queue, widgets, sending, agent } = conversation;
	const lastBlock = turn?.blocks.at(-1);
	const lastStep = lastBlock?.kind === "work" ? lastBlock.steps.at(-1) : undefined;
	const isShown = lastStep?.kind === "tool" && lastStep.state === "running";
	const isWriting = conversation.streaming !== undefined && lastBlock?.kind === "text";
	const isBusy = (workingSince !== undefined && !isShown && !isWriting) || sending !== undefined;
	const queued = [...queue.steering, ...queue.followUp];
	return (
		<div className="live-status" aria-live="polite">
			{Object.entries(widgets).map(([name, lines]) => (
				<div className="widget" key={name}>
					{lines.join("\n")}
				</div>
			))}
			{isBusy && (
				<div className="thinking">
					<span className="orbit" aria-hidden="true">
						<i />
					</span>
					<span className="shimmer">
						{agent.kind === "starting" ? "Starting" : activity ? ACTIVITIES[activity] : "Thinking"}
					</span>
					{workingSince !== undefined && <Elapsed since={workingSince} />}
				</div>
			)}
			{queued.map((text, index) => (
				<div className="user-message queued" key={`${index} ${text}`}>
					<div className="bubble">{text}</div>
					<span>Queued</span>
				</div>
			))}
		</div>
	);
}

const ACTIVITIES: Record<NonNullable<Conversation["activity"]>, string> = {
	compacting: "Summarizing earlier messages",
	retrying: "The provider is busy, trying again",
};

function Elapsed({ since }: { since: number }) {
	const [now, setNow] = useState(Date.now);
	useEffect(() => {
		const timer = setInterval(() => setNow(Date.now()), 1000);
		return () => clearInterval(timer);
	}, []);
	return <span className="elapsed">{formatDuration(now - since)}</span>;
}

export function CopyButton({ text, label }: { text: string; label: string }) {
	const [copied, setCopied] = useState(false);
	useEffect(() => {
		if (!copied) return;
		const timer = setTimeout(() => setCopied(false), 1500);
		return () => clearTimeout(timer);
	}, [copied]);
	return (
		<button
			type="button"
			className="icon-button"
			title={copied ? "Copied" : label}
			aria-label={copied ? "Copied" : label}
			onClick={() => void navigator.clipboard.writeText(text).then(() => setCopied(true))}
		>
			{copied ? <Check size={15} /> : <Copy size={15} />}
		</button>
	);
}
