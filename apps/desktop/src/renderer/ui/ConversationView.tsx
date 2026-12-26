import { ArrowDown, ChevronDown, FolderOpen, RotateCw } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { folderName } from "../lib/format.ts";
import { restart, startConversation, useApp } from "../state/app.ts";
import type { Conversation } from "../state/conversation.ts";
import { groupTurns, type Turn } from "../state/turns.ts";
import { Composer } from "./Composer.tsx";
import { Logo } from "./Logo.tsx";
import { Menu, MenuItem } from "./Menu.tsx";
import { QuestionDialog } from "./QuestionDialog.tsx";
import { Sky } from "./Sky.tsx";
import { openFolder } from "./TitleBar.tsx";
import { LiveStatus, TurnView } from "./TurnView.tsx";

/** How far from the end still counts as reading the newest text. */
const NEAR_END = 60;

export function ConversationView({ conversation }: { conversation: Conversation }) {
	const turns = useMemo(() => groupTurns(conversation), [conversation]);
	const isNew = turns.length === 0;
	const question = conversation.questions[0];
	const usage = conversation.stats?.contextUsage;
	return (
		<div className="conversation" data-new={isNew}>
			{isNew ? <Welcome conversation={conversation} /> : <Transcript conversation={conversation} turns={turns} />}
			<div className="dock">
				<Sky isWorking={conversation.workingSince !== undefined} filled={(usage?.percent ?? 0) / 100} />
				{conversation.agent.kind === "stopped" ? (
					<StoppedAgent conversation={conversation} message={conversation.agent.message} />
				) : (
					<Composer conversation={conversation} />
				)}
			</div>
			{question && <QuestionDialog key={question.id} conversation={conversation} question={question} />}
		</div>
	);
}

function Welcome({ conversation }: { conversation: Conversation }) {
	const saved = useApp((state) => state.saved);
	const folders = useMemo(
		() => [...new Set([conversation.cwd, ...(saved ?? []).map(({ cwd }) => cwd)])].filter(Boolean).slice(0, 8),
		[saved, conversation.cwd],
	);
	return (
		<div className="welcome">
			<Logo size={128} />
			<div className="welcome-line">
				<h2>Work in</h2>
				<Menu
					label="Project folder"
					className="project-button"
					button={
						<>
							{folderName(conversation.cwd)}
							<ChevronDown size={18} />
						</>
					}
				>
					{folders.map((folder) => (
						<MenuItem
							key={folder}
							checked={folder === conversation.cwd}
							hint={folder}
							onSelect={() => void startConversation(folder)}
						>
							{folderName(folder)}
						</MenuItem>
					))}
					<hr />
					<MenuItem icon={<FolderOpen size={15} />} onSelect={() => void openFolder()}>
						Open another folder
					</MenuItem>
				</Menu>
			</div>
		</div>
	);
}

/** Takes the composer's place: without its agent there is nobody to write to. */
function StoppedAgent({ conversation, message }: { conversation: Conversation; message: string }) {
	return (
		<div className="composer stopped" role="alert">
			<div>
				<strong>Saturn stopped in this conversation</strong>
				<p>{message}</p>
			</div>
			<button type="button" className="button primary" onClick={() => restart(conversation.key)}>
				<RotateCw size={15} />
				Start again
			</button>
		</div>
	);
}

function Transcript({ conversation, turns }: { conversation: Conversation; turns: Turn[] }) {
	const scroller = useRef<HTMLDivElement>(null);
	const content = useRef<HTMLDivElement>(null);
	/** Follows new text until the user scrolls up. */
	const follows = useRef(true);
	const [isAtEnd, setIsAtEnd] = useState(true);

	useLayoutEffect(() => {
		const element = scroller.current!;
		const stick = () => {
			if (follows.current) element.scrollTop = element.scrollHeight;
		};
		stick();
		const observer = new ResizeObserver(stick);
		observer.observe(content.current!);
		observer.observe(element);
		return () => observer.disconnect();
	}, []);

	// What the user just sent is always shown.
	const isSending = conversation.sending !== undefined;
	useEffect(() => {
		if (!isSending) return;
		follows.current = true;
		scroller.current!.scrollTop = scroller.current!.scrollHeight;
	}, [isSending]);

	const lastId = turns.at(-1)?.id;
	return (
		<>
			<section
				ref={scroller}
				className="transcript"
				aria-label="Messages"
				// biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling region must be reachable by keyboard
				tabIndex={0}
				onScroll={({ currentTarget: { scrollTop, scrollHeight, clientHeight } }) => {
					const atEnd = scrollHeight - scrollTop - clientHeight < NEAR_END;
					follows.current = atEnd;
					setIsAtEnd(atEnd);
				}}
			>
				<div ref={content} className="column">
					{turns.map((turn) => (
						<TurnView
							key={turn.id}
							turn={turn}
							conversationKey={conversation.key}
							cwd={conversation.cwd}
							isLive={turn.id === lastId && conversation.workingSince !== undefined}
							canFork={conversation.workingSince === undefined && conversation.agent.kind === "ready"}
						/>
					))}
					<LiveStatus conversation={conversation} turn={turns.at(-1)} />
				</div>
			</section>
			<Outline turns={turns} scroller={scroller} />
			{!isAtEnd && (
				<button
					type="button"
					className="to-end"
					title="Go to the newest message"
					aria-label="Go to the newest message"
					onClick={() => scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: "smooth" })}
				>
					<ArrowDown size={16} />
				</button>
			)}
		</>
	);
}

/** One mark for each message of the user, to go back to it. */
function Outline({ turns, scroller }: { turns: Turn[]; scroller: React.RefObject<HTMLDivElement | null> }) {
	const asked = turns.filter((turn) => turn.user);
	const [current, setCurrent] = useState<string>();
	const ids = asked.map(({ id }) => id).join(" ");

	useEffect(() => {
		const root = scroller.current!;
		const seen = new Set<string>();
		const observer = new IntersectionObserver(
			(entries) => {
				for (const { isIntersecting, target } of entries) {
					if (isIntersecting) seen.add(target.id);
					else seen.delete(target.id);
				}
				setCurrent(ids.split(" ").findLast((id) => seen.has(id)));
			},
			{ root },
		);
		for (const id of ids.split(" ")) {
			const turn = document.getElementById(id);
			if (turn) observer.observe(turn);
		}
		return () => observer.disconnect();
	}, [ids, scroller]);

	if (asked.length < 2) return null;
	return (
		<nav className="outline" aria-label="Your messages">
			{asked.map((turn) => (
				<button
					type="button"
					key={turn.id}
					aria-label={turn.user!.text.slice(0, 80) || "Image"}
					aria-current={turn.id === current ? "true" : undefined}
					onClick={() => document.getElementById(turn.id)?.scrollIntoView({ behavior: "smooth" })}
				>
					<span className="outline-label">{turn.user!.text.slice(0, 80) || "Image"}</span>
				</button>
			))}
		</nav>
	);
}
