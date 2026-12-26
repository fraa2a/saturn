import { ExternalLink, RefreshCw } from "lucide-react";
import { type PointerEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ChangedFile, WorkspaceChanges } from "../../shared/api.ts";
import { request } from "../lib/shell.ts";
import { attempt, useApp } from "../state/app.ts";
import { type Conversation, stripAnsi } from "../state/conversation.ts";
import { type Block, groupTurns, type Step } from "../state/turns.ts";
import { HighlightedCode } from "./CodeBlock.tsx";
import { DiffView } from "./DiffView.tsx";
import { Markdown } from "./Markdown.tsx";
import { CopyButton, StepLine } from "./TurnView.tsx";

const WIDTH = "saturn.panel";
const MIN_WIDTH = 320;
/** What the conversation keeps next to the panel. */
const MIN_STAGE = 420;

export function SidePanel({ conversation }: { conversation: Conversation }) {
	const tabs = useApp((state) => state.tabs[conversation.key]);
	const tab = tabs?.list[tabs.active];
	return (
		<aside className="panel" aria-label="Side panel">
			<ResizeHandle />
			{tab?.kind === "changes" && <Changes conversation={conversation} />}
			{tab?.kind === "work" && <WorkDetails conversation={conversation} workId={tab.workId} stepId={tab.stepId} />}
			{!tab && <p className="panel-empty">Open a step of the work or the changes to see them here.</p>}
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
	workId: string;
	stepId?: string;
}

function WorkDetails({ conversation, workId, stepId }: WorkDetailsProps) {
	const work = useMemo(
		() =>
			groupTurns(conversation)
				.flatMap((turn) => turn.blocks)
				.find((block): block is Extract<Block, { kind: "work" }> => block.kind === "work" && block.id === workId),
		[conversation, workId],
	);
	useEffect(() => {
		if (stepId) document.getElementById(`step-${stepId}`)?.scrollIntoView({ block: "start" });
	}, [stepId]);
	if (!work) return <p className="panel-empty">These steps are no longer in the conversation.</p>;
	return (
		<div className="panel-scroll">
			{work.steps.map((step) => (
				<section className="step" key={step.id} id={`step-${step.id}`} data-current={step.id === stepId}>
					<header>
						<StepLine step={step} cwd={conversation.cwd} />
						<CopyButton text={textOf(step)} label="Copy output" />
					</header>
					<StepBody step={step} />
				</section>
			))}
		</div>
	);
}

function StepBody({ step }: { step: Step }) {
	if (step.kind === "thought") return <Markdown text={step.text} />;
	if (step.kind === "command") {
		return (
			<>
				<Command text={step.command} />
				<Output text={step.output} />
			</>
		);
	}
	const { name, args, output } = step;
	const patch = (output?.details as { patch?: unknown } | undefined)?.patch;
	const images = output?.content.filter((part) => part.type === "image") ?? [];
	return (
		<>
			<ToolInput name={name} args={args} />
			{typeof patch === "string" && step.state === "done" ? (
				<DiffView patch={patch} />
			) : (
				<Output text={textOf(step)} isFailed={step.state === "failed"} />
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

/** Tools whose label already says all their input. */
const PLAIN_TOOLS = new Set(["read", "edit", "ls", "find", "grep"]);

function ToolInput({ name, args }: { name: string; args: Record<string, unknown> }) {
	if (typeof args.command === "string") return <Command text={args.command} />;
	if (name === "write" && typeof args.content === "string") {
		const language = typeof args.path === "string" ? args.path.split(".").at(-1) : undefined;
		return (
			<pre className="output">
				<HighlightedCode code={args.content} language={language} />
			</pre>
		);
	}
	if (PLAIN_TOOLS.has(name) || Object.keys(args).length === 0) return null;
	// A script reads better as code than inside JSON.
	const [only] = Object.values(args);
	const isScript = Object.keys(args).length === 1 && typeof only === "string";
	return (
		<pre className="output input">
			<HighlightedCode
				code={isScript ? String(only) : JSON.stringify(args, null, 2)}
				language={isScript ? "javascript" : "json"}
			/>
		</pre>
	);
}

function Command({ text }: { text: string }) {
	return (
		<pre className="output input">
			<HighlightedCode code={text} language="bash" />
		</pre>
	);
}

function Output({ text, isFailed = false }: { text: string; isFailed?: boolean }) {
	if (!text.trim()) return null;
	return (
		<pre className="output" data-failed={isFailed}>
			{stripAnsi(text)}
		</pre>
	);
}

function textOf(step: Step): string {
	if (step.kind === "thought") return step.text;
	if (step.kind === "command") return step.output;
	return (step.output?.content ?? [])
		.filter((part) => part.type === "text")
		.map((part) => part.text)
		.join("\n");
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
					<RefreshCw size={14} />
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
								<ExternalLink size={14} />
							</button>
						)}
					</div>
					<div className="panel-scroll" key={shown.path}>
						{shown.patch ? (
							<DiffView patch={shown.patch} />
						) : (
							<p className="panel-empty">No text to compare: the file is empty, very large or not text.</p>
						)}
					</div>
				</>
			)}
		</div>
	);
}

function ChangeCount({ additions, deletions }: { additions: number; deletions: number }) {
	return (
		<span className="change-count">
			{additions > 0 && <ins>+{additions}</ins>}
			{deletions > 0 && <del>-{deletions}</del>}
		</span>
	);
}
