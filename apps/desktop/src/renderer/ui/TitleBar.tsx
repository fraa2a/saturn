import { folderName } from "../lib/format.ts";
import { request } from "../lib/shell.ts";
import { countWorking } from "../state/agents.ts";
import {
	attempt,
	compact,
	currentConversation,
	currentPage,
	currentTab,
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
import { AgentState } from "./AgentState.tsx";
import { Icon } from "./Icon.tsx";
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
							<Icon name="chevron-down" size={12} />
						</>
					}
				>
					<MenuItem icon={<Icon name="plus" size={15} />} hint="Ctrl N" onSelect={newConversation}>
						New conversation
					</MenuItem>
					<MenuItem icon={<Icon name="folder-open" size={15} />} onSelect={() => void openFolder()}>
						Open folder
					</MenuItem>
					<MenuItem
						icon={<Icon name="search" size={15} />}
						hint="Ctrl K"
						onSelect={() => setOverlay({ kind: "search" })}
					>
						Search
					</MenuItem>
					<hr />
					<MenuItem icon={<Icon name="cog" size={15} />} hint="Ctrl ," onSelect={() => show({ kind: "settings" })}>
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
					<Icon name="columns-one-two-thirds" size={16} />
				</button>
				<button
					type="button"
					className="icon-button wide-only"
					title="Back (Alt Left)"
					aria-label="Back"
					disabled={!canGoBack}
					onClick={() => travel(-1)}
				>
					<Icon name="arrow-left" size={16} />
				</button>
				<button
					type="button"
					className="icon-button wide-only"
					title="Forward (Alt Right)"
					aria-label="Forward"
					disabled={!canGoForward}
					onClick={() => travel(1)}
				>
					<Icon name="arrow-right" size={16} />
				</button>
				<button
					type="button"
					className="icon-button wide-only"
					title="Search (Ctrl K)"
					aria-label="Search"
					onClick={() => setOverlay({ kind: "search" })}
				>
					<Icon name="search" size={16} />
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
				{!panel && conversation && <WorkingAgents conversation={conversation} />}
				{conversation && (
					<button
						type="button"
						className="icon-button"
						title="Side panel (Ctrl J)"
						aria-label="Side panel"
						aria-pressed={panel}
						onClick={togglePanel}
					>
						<span className="mirrored">
							<Icon name="columns-one-two-thirds" size={16} />
						</span>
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
		<Menu label="Conversation actions" align="end" button={<Icon name="dots-vertical" size={16} />}>
			{path && (
				<MenuItem
					icon={<Icon name="pencil" size={15} />}
					onSelect={() => setOverlay({ kind: "rename", path, title })}
				>
					Rename
				</MenuItem>
			)}
			<MenuItem icon={<Icon name="arrow-join" size={15} />} disabled={!isReady} onSelect={() => void compact(key)}>
				Summarize earlier messages
			</MenuItem>
			<MenuItem icon={<Icon name="download" size={15} />} disabled={!isReady} onSelect={() => void exportHtml(key)}>
				Export as a web page
			</MenuItem>
			<MenuItem icon={<Icon name="folder-open" size={15} />} onSelect={() => void attempt(request("openPath", cwd))}>
				Open project folder
			</MenuItem>
			{path && (
				<MenuItem
					icon={<Icon name="duplicate" size={15} />}
					onSelect={() => void navigator.clipboard.writeText(path)}
				>
					Copy session file path
				</MenuItem>
			)}
			{path && (
				<>
					<hr />
					<MenuItem
						icon={<Icon name="trash" size={15} />}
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

const TABS: { kind: PanelTab["kind"]; name: string }[] = [
	{ kind: "agents", name: "Agents" },
	{ kind: "changes", name: "Changes" },
	{ kind: "work", name: "Steps" },
];

function PanelTabs({ conversation }: { conversation: Conversation }) {
	const current = useApp((state) => currentTab(state, conversation).kind);
	const working = countWorking(conversation);
	return (
		<div className="panel-tabs" role="tablist" aria-label="Side panel" focusgroup="tablist">
			{TABS.map(({ kind, name }) => (
				<button
					type="button"
					role="tab"
					key={kind}
					aria-selected={kind === current}
					onClick={() => openTab(conversation.key, { kind })}
				>
					{name}
					{kind === "agents" && working > 0 && <span className="count">{working}</span>}
				</button>
			))}
		</div>
	);
}

/** Says that agents work while the panel that lists them is closed. */
function WorkingAgents({ conversation }: { conversation: Conversation }) {
	const working = countWorking(conversation);
	if (working === 0) return null;
	return (
		<button type="button" className="working-agents" onClick={() => openTab(conversation.key, { kind: "agents" })}>
			<AgentState status="running" />
			{working} {working === 1 ? "agent" : "agents"}
		</button>
	);
}
