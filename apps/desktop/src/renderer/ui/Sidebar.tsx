import { useEffect, useState } from "react";
import type { ConversationSummary } from "../../shared/api.ts";
import { folderName, formatAge } from "../lib/format.ts";
import {
	type AppState,
	currentConversation,
	currentPage,
	isEmpty,
	newConversation,
	openSaved,
	setGrouping,
	setOverlay,
	show,
	titleOf,
	useApp,
} from "../state/app.ts";
import type { Conversation } from "../state/conversation.ts";
import { ThreadList } from "./elements/thread-list.tsx";
import { Icon } from "./Icon.tsx";
import { Menu, MenuItem } from "./Menu.tsx";

/** A row of the list: a saved conversation, an open one, or both. */
interface Row {
	id: string;
	/** The session file, once there is one. */
	path?: string;
	title: string;
	cwd: string;
	modified: number;
	status: "working" | "asking" | "unseen" | "idle";
	open: () => void;
}

interface Group {
	name: string;
	/** Told apart by more than its name: two projects can share one. */
	id: string;
	rows: Row[];
}

const FIRST_ROWS = 8;
const CLOCK_MS = 30_000;

export function Sidebar() {
	const page = useApp(currentPage);
	const current = useApp(currentConversation);
	const saved = useApp((state) => state.saved);
	const open = useApp((state) => state.open);
	const grouping = useApp((state) => state.grouping);
	const now = useClock();
	const groups = groupRows(createRows(saved ?? [], open), grouping);
	return (
		<aside className="sidebar" aria-label="Conversations">
			<button type="button" className="new-button" onClick={newConversation}>
				<Icon name="plus" size={16} />
				New conversation
			</button>
			<button
				type="button"
				className="side-link"
				aria-current={page?.kind === "plugins" ? "page" : undefined}
				onClick={() => show({ kind: "plugins" })}
			>
				<Icon name="package" size={16} />
				Plugins
			</button>
			<div className="side-list">
				<div className="side-options">
					<Menu label="Group conversations" align="end" button={<Icon name="adjustments" size={14} />}>
						<GroupingItem value="status" current={grouping}>
							By status
						</GroupingItem>
						<GroupingItem value="project" current={grouping}>
							By project
						</GroupingItem>
					</Menu>
				</div>
				{!saved && <SidebarSkeleton />}
				{saved && groups.length === 0 && <p className="side-empty">Your conversations will be listed here.</p>}
				{groups.map((group) => (
					<SidebarGroup key={group.id} group={group} now={now} current={current?.path ?? current?.key} />
				))}
			</div>
			<button
				type="button"
				className="side-link"
				aria-current={page?.kind === "settings" ? "page" : undefined}
				onClick={() => show({ kind: "settings" })}
			>
				<Icon name="cog" size={16} />
				Settings
			</button>
		</aside>
	);
}

interface GroupingItemProps {
	value: AppState["grouping"];
	current: AppState["grouping"];
	children: string;
}

function GroupingItem({ value, current, children }: GroupingItemProps) {
	return (
		<MenuItem checked={value === current} onSelect={() => setGrouping(value)}>
			{children}
		</MenuItem>
	);
}

function SidebarGroup({ group, now, current }: { group: Group; now: number; current?: string }) {
	const [showsAll, setShowsAll] = useState(false);
	const rows = showsAll || group.rows.length === FIRST_ROWS + 1 ? group.rows : group.rows.slice(0, FIRST_ROWS);
	const hidden = group.rows.length - rows.length;
	return (
		<ThreadList
			name={group.name}
			activeId={current}
			threads={rows.map((row) => ({
				id: row.id,
				title: row.title,
				hint: `${row.title}\n${row.cwd}`,
				status: <RowStatus row={row} now={now} />,
				onOpen: row.open,
				...actionsOf(row),
			}))}
		>
			{hidden > 0 && (
				<button type="button" className="side-more" onClick={() => setShowsAll(true)}>
					Show {hidden} more
				</button>
			)}
		</ThreadList>
	);
}

/** Only a conversation with a file can be renamed or deleted. */
function actionsOf({ path, title }: Row) {
	if (!path) return undefined;
	return {
		onRename: () => setOverlay({ kind: "rename", path, title }),
		onDelete: () => setOverlay({ kind: "delete", path, title }),
	};
}

function RowStatus({ row, now }: { row: Row; now: number }) {
	switch (row.status) {
		case "working":
			return (
				<span className="orbit" role="img" aria-label="Working">
					<i />
				</span>
			);
		case "asking":
			return <span className="side-dot asking" role="img" aria-label="Needs your answer" />;
		case "unseen":
			return <span className="side-dot unseen" role="img" aria-label="Finished" />;
		case "idle":
			return <time>{formatAge(row.modified, now)}</time>;
	}
}

function SidebarSkeleton() {
	return (
		<div className="side-skeleton" aria-hidden="true">
			{[72, 88, 60, 80, 66].map((width) => (
				<i key={width} style={{ width: `${width}%` }} />
			))}
		</div>
	);
}

function createRows(saved: ConversationSummary[], open: Record<string, Conversation>): Row[] {
	const conversations = Object.values(open).filter((conversation) => !isEmpty(conversation));
	const byPath = new Map(conversations.map((conversation) => [conversation.path, conversation]));
	const rows = saved.map((summary): Row => {
		const conversation = byPath.get(summary.path);
		byPath.delete(summary.path);
		return {
			id: summary.path,
			path: summary.path,
			title: conversation?.name ?? summary.title,
			cwd: summary.cwd,
			modified: summary.modified,
			status: statusOf(conversation),
			open: () => void openSaved(summary.path),
		};
	});
	// A conversation that just began has no file on disk yet.
	for (const conversation of byPath.values()) {
		rows.unshift({
			id: conversation.path ?? conversation.key,
			path: conversation.path,
			title: titleOf(saved, conversation),
			cwd: conversation.cwd,
			modified: Date.now(),
			status: statusOf(conversation),
			open: () => show({ kind: "conversation", key: conversation.key }),
		});
	}
	return rows.sort((a, b) => b.modified - a.modified);
}

function statusOf(conversation: Conversation | undefined): Row["status"] {
	if (conversation?.questions.length) return "asking";
	if (conversation?.workingSince || conversation?.sending) return "working";
	return conversation?.unseen ? "unseen" : "idle";
}

function groupRows(rows: Row[], grouping: AppState["grouping"]): Group[] {
	if (grouping === "status") {
		const isRunning = (row: Row) => row.status === "working" || row.status === "asking";
		return [
			{ id: "running", name: "Running", rows: rows.filter(isRunning) },
			{ id: "idle", name: "Idle", rows: rows.filter((row) => !isRunning(row)) },
		].filter((group) => group.rows.length > 0);
	}
	return [...Map.groupBy(rows, (row) => row.cwd)].map(([cwd, projectRows]) => ({
		id: cwd,
		name: folderName(cwd) || "No project",
		rows: projectRows,
	}));
}

/** The time, renewed often enough for ages in minutes. */
function useClock(): number {
	const [now, setNow] = useState(Date.now);
	useEffect(() => {
		const timer = setInterval(() => setNow(Date.now()), CLOCK_MS);
		return () => clearInterval(timer);
	}, []);
	return now;
}
