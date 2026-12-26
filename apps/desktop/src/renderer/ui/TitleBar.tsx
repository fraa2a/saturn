import {
	ArrowLeft,
	ArrowRight,
	ChevronDown,
	Copy,
	Download,
	EllipsisVertical,
	FileDiff,
	FolderOpen,
	ListChecks,
	Minimize2,
	PanelLeft,
	PanelRight,
	Pencil,
	Plus,
	Search,
	Settings,
	Trash2,
	X,
} from "lucide-react";
import { folderName } from "../lib/format.ts";
import { request } from "../lib/shell.ts";
import {
	attempt,
	closeTab,
	compact,
	currentConversation,
	currentPage,
	exportHtml,
	isEmpty,
	newConversation,
	openTab,
	type PanelTab,
	setOverlay,
	show,
	startConversation,
	titleOf,
	togglePanel,
	toggleSidebar,
	travel,
	useApp,
} from "../state/app.ts";
import type { Conversation } from "../state/conversation.ts";
import { Logo } from "./Logo.tsx";
import { Menu, MenuItem } from "./Menu.tsx";
import { WindowControls } from "./WindowControls.tsx";

export function TitleBar() {
	const page = useApp(currentPage);
	const conversation = useApp(currentConversation);
	const canGoBack = useApp((state) => state.position > 0);
	const canGoForward = useApp((state) => state.position < state.history.length - 1);
	const panel = useApp((state) => state.panel);
	return (
		<header className="title-bar" data-tauri-drag-region="deep">
			<div className="title-start">
				<Menu
					label="Saturn menu"
					className="brand-button"
					button={
						<>
							<Logo size={22} />
							<ChevronDown size={12} />
						</>
					}
				>
					<MenuItem icon={<Plus size={15} />} hint="Ctrl N" onSelect={newConversation}>
						New conversation
					</MenuItem>
					<MenuItem icon={<FolderOpen size={15} />} onSelect={() => void openFolder()}>
						Open folder
					</MenuItem>
					<MenuItem icon={<Search size={15} />} hint="Ctrl K" onSelect={() => setOverlay({ kind: "search" })}>
						Search
					</MenuItem>
					<hr />
					<MenuItem icon={<Settings size={15} />} hint="Ctrl ," onSelect={() => show({ kind: "settings" })}>
						Settings
					</MenuItem>
				</Menu>
				<button
					type="button"
					className="icon-button"
					title="Sidebar (Ctrl B)"
					aria-label="Sidebar"
					onClick={toggleSidebar}
				>
					<PanelLeft size={16} />
				</button>
				<button
					type="button"
					className="icon-button wide-only"
					title="Back (Alt Left)"
					aria-label="Back"
					disabled={!canGoBack}
					onClick={() => travel(-1)}
				>
					<ArrowLeft size={16} />
				</button>
				<button
					type="button"
					className="icon-button wide-only"
					title="Forward (Alt Right)"
					aria-label="Forward"
					disabled={!canGoForward}
					onClick={() => travel(1)}
				>
					<ArrowRight size={16} />
				</button>
				<button
					type="button"
					className="icon-button wide-only"
					title="Search (Ctrl K)"
					aria-label="Search"
					onClick={() => setOverlay({ kind: "search" })}
				>
					<Search size={16} />
				</button>
			</div>
			<div className="title-main">
				{page?.kind === "plugins" && <span className="crumb-title">Plugins</span>}
				{page?.kind === "settings" && <span className="crumb-title">Settings</span>}
				{conversation && <Breadcrumb conversation={conversation} />}
				{conversation && !isEmpty(conversation) && <ConversationMenu conversation={conversation} />}
			</div>
			<div className="title-end">
				{panel && conversation && <PanelTabs conversation={conversation} />}
				{conversation && (
					<button
						type="button"
						className="icon-button"
						title="Side panel (Ctrl J)"
						aria-label="Side panel"
						aria-pressed={panel}
						onClick={togglePanel}
					>
						<PanelRight size={16} />
					</button>
				)}
			</div>
			<WindowControls />
		</header>
	);
}

export async function openFolder(): Promise<void> {
	const folder = await attempt(request("chooseFolder"));
	if (folder) await startConversation(folder);
}

function Breadcrumb({ conversation }: { conversation: Conversation }) {
	const title = useApp((state) => titleOf(state.saved, conversation));
	return (
		<nav className="breadcrumb" aria-label="Conversation">
			<button
				type="button"
				title={conversation.cwd}
				onClick={() => void attempt(request("openPath", conversation.cwd))}
			>
				{folderName(conversation.cwd)}
			</button>
			<span aria-hidden="true">/</span>
			<h1 className="crumb-title">{title}</h1>
		</nav>
	);
}

function ConversationMenu({ conversation }: { conversation: Conversation }) {
	const title = useApp((state) => titleOf(state.saved, conversation));
	const { key, path, cwd } = conversation;
	const isReady = conversation.agent.kind === "ready" && !conversation.workingSince;
	return (
		<Menu label="Conversation actions" align="end" button={<EllipsisVertical size={16} />}>
			{path && (
				<MenuItem icon={<Pencil size={15} />} onSelect={() => setOverlay({ kind: "rename", path, title })}>
					Rename
				</MenuItem>
			)}
			<MenuItem icon={<Minimize2 size={15} />} disabled={!isReady} onSelect={() => void compact(key)}>
				Summarize earlier messages
			</MenuItem>
			<MenuItem icon={<Download size={15} />} disabled={!isReady} onSelect={() => void exportHtml(key)}>
				Export as a web page
			</MenuItem>
			<MenuItem icon={<FolderOpen size={15} />} onSelect={() => void attempt(request("openPath", cwd))}>
				Open project folder
			</MenuItem>
			{path && (
				<MenuItem icon={<Copy size={15} />} onSelect={() => void navigator.clipboard.writeText(path)}>
					Copy session file path
				</MenuItem>
			)}
			{path && (
				<>
					<hr />
					<MenuItem
						icon={<Trash2 size={15} />}
						danger
						onSelect={() => setOverlay({ kind: "delete", path, title })}
					>
						Delete
					</MenuItem>
				</>
			)}
		</Menu>
	);
}

const TAB_NAMES: Record<PanelTab["kind"], string> = { changes: "Changes", work: "Work" };

function PanelTabs({ conversation: { key } }: { conversation: Conversation }) {
	const tabs = useApp((state) => state.tabs[key]);
	return (
		<div className="panel-tabs">
			<div className="tab-list" role="tablist" aria-label="Side panel" focusgroup="tablist">
				{tabs?.list.map((tab, index) => (
					<div className="tab" key={tab.kind} data-active={index === tabs.active}>
						<button
							type="button"
							role="tab"
							aria-selected={index === tabs.active}
							onClick={() => openTab(key, tab)}
						>
							{tab.kind === "changes" ? <FileDiff size={14} /> : <ListChecks size={14} />}
							{TAB_NAMES[tab.kind]}
						</button>
						<button
							type="button"
							aria-label={`Close ${TAB_NAMES[tab.kind]}`}
							onClick={() => closeTab(key, index)}
						>
							<X size={13} />
						</button>
					</div>
				))}
			</div>
			{!tabs?.list.some(({ kind }) => kind === "changes") && (
				<button
					type="button"
					className="icon-button"
					title="Show changes"
					aria-label="Show changes"
					onClick={() => openTab(key, { kind: "changes" })}
				>
					<Plus size={15} />
				</button>
			)}
		</div>
	);
}
