import { type PointerEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ChangedFile, WorkspaceChanges } from "../../shared/api.ts";
import { request } from "../lib/shell.ts";
import { attempt, currentTab, useApp } from "../state/app.ts";
import { type Conversation, textOfOutput } from "../state/conversation.ts";
import { type Block, groupTurns, type Step } from "../state/turns.ts";
import { AgentsPanel } from "./AgentsPanel.tsx";
import { HighlightedCode } from "./CodeBlock.tsx";
import { DiffView } from "./DiffView.tsx";
import { ChangeCount } from "./elements/code-diff.tsx";
import { CopyButton } from "./elements/message-actions.tsx";
import { cn, field } from "./elements/surfaces.tsx";
import { TerminalBlock, TerminalOutput } from "./elements/terminal-block.tsx";
import { StepLabel } from "./elements/tool-timeline.tsx";
import { Icon } from "./Icon.tsx";
import { Markdown } from "./Markdown.tsx";
import { describeStep } from "./TurnView.tsx";

const WIDTH = "saturn.panel";
const MIN_WIDTH = 320;
/** What the conversation keeps next to the panel. */
const MIN_STAGE = 420;

export function SidePanel({ conversation }: { conversation: Conversation }) {
	const tab = useApp((state) => currentTab(state, conversation));
	return (
		<aside className="panel" aria-label="Side panel">
			<ResizeHandle />
			{tab.kind === "agents" && <AgentsPanel conversation={conversation} agentId={tab.agentId} />}
			{tab.kind === "changes" && <Changes conversation={conversation} />}
			{tab.kind === "work" && <WorkDetails conversation={conversation} workId={tab.workId} stepId={tab.stepId} />}
		</aside>
	);
}

function ResizeHandle() {
	const [width, setWidth] = useState(
		() => Number(localStorage.getItem(WIDTH)) || Math.round(window.innerWidth * 0.36),
	);
	const resize = (wanted: number) => {
		const next = Math.max(MIN_WIDTH, Math.min(wanted, window.innerWidth - MIN_STAGE));
		setWidth(next);
		localStorage.setItem(WIDTH, String(next));
	};
	useEffect(() => {
		document.documentElement.style.setProperty("--panel-width", `${width}px`);
	}, [width]);
	return (
		// biome-ignore lint/a11y/useSemanticElements: a rule cannot be dragged
		<div
			className="resize-handle"
			role="separator"
			aria-orientation="vertical"
			aria-label="Panel width"
			aria-valuenow={width}
			tabIndex={0}
			onPointerDown={(event) => event.currentTarget.setPointerCapture(event.pointerId)}
			onPointerMove={(event: PointerEvent) => {
				if (event.currentTarget.hasPointerCapture(event.pointerId)) resize(window.innerWidth - event.clientX);
			}}
			onKeyDown={(event) => {
				if (event.key === "ArrowLeft") resize(width + 24);
				if (event.key === "ArrowRight") resize(width - 24);
			}}
		/>
	);
}

// The steps of one stretch of work

interface WorkDetailsProps {
	conversation: Conversation;
	/** Without one, the latest. */
	workId?: string;
	stepId?: string;
}

function WorkDetails({ conversation, workId, stepId }: WorkDetailsProps) {
	const work = useMemo(
		() =>
			groupTurns(conversation)
				.flatMap((turn) => turn.blocks)
				.findLast(
					(block): block is Extract<Block, { kind: "work" }> =>
						block.kind === "work" && (workId === undefined || block.id === workId),
				),
		[conversation, workId],
	);
	useEffect(() => {
		if (stepId) document.getElementById(`step-${stepId}`)?.scrollIntoView({ block: "start" });
	}, [stepId]);
	if (!work) {
		const text = workId ? "These steps are no longer in the conversation." : "The agent has not used any tool yet.";
		return <p className="panel-empty">{text}</p>;
	}
	return (
		<div className="panel-scroll">
			{work.steps.map((step) => (
				<section className="step" key={step.id} id={`step-${step.id}`} data-current={step.id === stepId}>
					<header>
						<span className="flex min-w-0 items-center gap-2 text-[13.5px]">
							<StepLabel
								step={{ ...describeStep(step, conversation.cwd), ...(isShell(step) && { target: undefined }) }}
							/>
						</span>
						<CopyButton text={textOf(step)} label="Copy output" />
					</header>
					<StepBody step={step} />
				</section>
			))}
		</div>
	);
}

/** Its command is written in full under its label. */
function isShell(step: Step): boolean {
	return step.kind === "command" || (step.kind === "tool" && typeof step.args.command === "string");
}

function StepBody({ step }: { step: Step }) {
	if (step.kind === "thought") return <Markdown text={step.text} />;
	if (step.kind === "command") {
		return (
			<TerminalBlock
				command={<HighlightedCode code={step.command} language="bash" />}
				output={step.output}
				state={step.exitCode ? "failed" : "done"}
				exitCode={step.exitCode}
			/>
		);
	}
	const { name, args, output, state } = step;
	if (typeof args.command === "string") {
		return (
			<TerminalBlock
				command={<HighlightedCode code={args.command} language="bash" />}
				output={textOf(step)}
				state={state}
			/>
		);
	}
	const patch = (output?.details as { patch?: unknown } | undefined)?.patch;
	const images = output?.content.filter((part) => part.type === "image") ?? [];
	return (
		<>
			<ToolInput name={name} args={args} />
			{typeof patch === "string" && state === "done" ? (
				<DiffView patch={patch} className={cn(field, "mt-1.5 max-h-130 rounded-2xl")} />
			) : (
				<Output text={textOf(step)} isFailed={state === "failed"} />
			)}
			{images.map((image) => (
				<img
					className="step-image"
					key={image.data.slice(-64)}
					src={`data:${image.mimeType};base64,${image.data}`}
					alt="Read by the agent"
				/>
			))}
		</>
	);
}

const INPUT = cn(
	field,
	"mt-1.5 max-h-115 select-text overflow-auto whitespace-pre-wrap rounded-2xl px-3.5 py-2.5 font-mono text-[12.5px] leading-relaxed wrap-anywhere",
);

/** Tools whose label already says all their input. */
const PLAIN_TOOLS = new Set(["read", "edit", "multiedit", "ls", "find", "glob", "grep"]);

function ToolInput({ name, args }: { name: string; args: Record<string, unknown> }) {
	const path = args.path ?? args.file_path;
	if (name.toLowerCase() === "write" && typeof args.content === "string") {
		const language = typeof path === "string" ? path.split(".").at(-1) : undefined;
		return (
			<pre className={INPUT}>
				<HighlightedCode code={args.content} language={language} />
			</pre>
		);
	}
	if (PLAIN_TOOLS.has(name.toLowerCase()) || Object.keys(args).length === 0) return null;
	// A script reads better as code than inside JSON.
	const [only] = Object.values(args);
	const isScript = Object.keys(args).length === 1 && typeof only === "string";
	return (
		<pre className={INPUT}>
			<HighlightedCode
				code={isScript ? String(only) : JSON.stringify(args, null, 2)}
				language={isScript ? "javascript" : "json"}
			/>
		</pre>
	);
}

function Output({ text, isFailed }: { text: string; isFailed: boolean }) {
	if (!text.trim()) return null;
	return (
		<TerminalOutput
			text={text}
			className={cn(field, "mt-1.5 rounded-2xl font-mono text-[12.5px] leading-relaxed", isFailed && "text-red-400")}
		/>
	);
}

function textOf(step: Step): string {
	if (step.kind === "thought") return step.text;
	if (step.kind === "command") return step.output;
	return step.output ? textOfOutput(step.output) : "";
}

// Uncommitted changes

const STATUS_LETTERS: Record<ChangedFile["status"], string> = {
	added: "A",
	modified: "M",
	deleted: "D",
	renamed: "R",
	untracked: "U",
};

function Changes({ conversation: { cwd, items } }: { conversation: Conversation }) {
	const [changes, setChanges] = useState<WorkspaceChanges>();
	const [path, setPath] = useState<string>();
	const latest = useRef(0);
	const read = useCallback(async () => {
		latest.current += 1;
		const number = latest.current;
		const found = await attempt(request("readChanges", cwd));
		if (found && number === latest.current) setChanges(found);
	}, [cwd]);

	// Each message may follow an edit, and the window may come back from an editor.
	// biome-ignore lint/correctness/useExhaustiveDependencies: a new message is the reason to read again
	useEffect(() => {
		void read();
	}, [read, items.length]);
	useEffect(() => {
		window.addEventListener("focus", read);
		return () => window.removeEventListener("focus", read);
	}, [read]);

	if (!changes) return <p className="panel-empty">Reading changes</p>;
	if (changes.kind === "not_a_repository") {
		return <p className="panel-empty">This folder is not a Git repository, so there are no changes to compare.</p>;
	}
	const { root, branch, files } = changes;
	const shown = files.find((file) => file.path === path) ?? files[0];
	return (
		<div className="changes">
			<header className="changes-head">
				<span title="Branch">{branch}</span>
				<ChangeCount
					additions={files.reduce((sum, file) => sum + file.additions, 0)}
					deletions={files.reduce((sum, file) => sum + file.deletions, 0)}
				/>
				<button type="button" className="icon-button" title="Read again" aria-label="Read again" onClick={read}>
					<Icon name="refresh" size={14} />
				</button>
			</header>
			{!shown && <p className="panel-empty">No uncommitted changes.</p>}
			{shown && (
				<>
					<div className="file-list" role="listbox" aria-label="Changed files" focusgroup="listbox">
						{files.map((file) => (
							<button
								type="button"
								key={file.path}
								role="option"
								aria-selected={file === shown}
								title={file.path}
								onClick={() => setPath(file.path)}
							>
								<span className="file-status" data-status={file.status} title={file.status}>
									{STATUS_LETTERS[file.status]}
								</span>
								<span className="file-path">
									<bdi>{file.path}</bdi>
								</span>
								<ChangeCount additions={file.additions} deletions={file.deletions} />
							</button>
						))}
					</div>
					<div className="file-head">
						<span title={shown.path}>{shown.path}</span>
						{shown.status !== "deleted" && (
							<button
								type="button"
								className="icon-button"
								title="Open file"
								aria-label="Open file"
								onClick={() => void attempt(request("openPath", `${root}/${shown.path}`))}
							>
								<Icon name="external-link" size={14} />
							</button>
						)}
					</div>
					<div className="panel-scroll" key={shown.path}>
						{shown.patch ? (
							<DiffView patch={shown.patch} className="overflow-visible" />
						) : (
							<p className="panel-empty">No text to compare: the file is empty, very large or not text.</p>
						)}
					</div>
				</>
			)}
		</div>
	);
}
