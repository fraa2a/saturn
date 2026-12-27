import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { folderName } from "../lib/format.ts";
import { restart, startConversation, useApp } from "../state/app.ts";
import type { Conversation } from "../state/conversation.ts";
import { answerOf, groupTurns, type Turn } from "../state/turns.ts";
import { Composer } from "./Composer.tsx";
import { ComposerBar } from "./elements/composer.tsx";
import { ConversationMap } from "./elements/conversation-map.tsx";
import { cn, floating } from "./elements/surfaces.tsx";
import { Icon } from "./Icon.tsx";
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
				<Sky
					isWorking={conversation.workingSince !== undefined}
					isWhole={isNew}
					filled={(usage?.percent ?? 0) / 100}
				/>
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
			<div className="welcome-line">
				<h2>Work in</h2>
				<Menu
					label="Project folder"
					className="project-button"
					button={
						<>
							{folderName(conversation.cwd)}
							<Icon name="chevron-down" size={18} />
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
					<MenuItem icon={<Icon name="folder-open" size={15} />} onSelect={() => void openFolder()}>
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
		<ComposerBar className="flex-row items-center justify-between gap-4 p-4" role="alert">
			<div className="min-w-0">
				<strong className="font-medium">Saturn stopped in this conversation</strong>
				<p className="max-h-24 select-text overflow-auto whitespace-pre-wrap text-[13px] text-foreground/75 wrap-anywhere">
					{message}
				</p>
			</div>
			<button type="button" className="button primary" onClick={() => restart(conversation.key)}>
				<Icon name="restart" size={15} />
				Start again
			</button>
		</ComposerBar>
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
							isLast={turn.id === lastId}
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
					className={cn(
						floating,
						"fade-in slide-in-from-bottom-2 -translate-x-1/2 absolute bottom-52 left-1/2 z-1 flex animate-in items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs duration-200 hover:border-foreground/40 motion-reduce:animate-none",
					)}
					onClick={() => scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: "smooth" })}
				>
					<Icon name="arrow-down" className="size-3.5 opacity-60" />
					Newest message
				</button>
			)}
		</>
	);
}

/** One mark for each message of the user, to go back to it. */
function Outline({ turns, scroller }: { turns: Turn[]; scroller: React.RefObject<HTMLDivElement | null> }) {
	const asked = turns.filter((turn) => turn.user);
	const [visibleIds, setVisibleIds] = useState<ReadonlySet<string>>(new Set());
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
				setVisibleIds(new Set(seen));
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
		<ConversationMap
			entries={asked.map((turn) => ({
				id: turn.id,
				title: turn.user!.text.slice(0, 160) || "Image",
				preview: answerOf(turn).slice(0, 240),
			}))}
			visibleIds={visibleIds}
			onSelect={(id) => document.getElementById(id)?.scrollIntoView({ behavior: "smooth" })}
		/>
	);
}
