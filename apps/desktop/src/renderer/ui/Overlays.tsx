import { Blocks, FolderOpen, MessageSquare, Plus, Settings } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useEffect, useId, useState } from "react";
import type { ConversationSummary } from "../../shared/api.ts";
import { folderName, formatAge } from "../lib/format.ts";
import {
	decideTrust,
	deleteConversation,
	newConversation,
	openSaved,
	renameConversation,
	setOverlay,
	show,
	useApp,
} from "../state/app.ts";
import { Dialog } from "./Dialog.tsx";
import { TextForm } from "./QuestionDialog.tsx";
import { openFolder } from "./TitleBar.tsx";

export function Overlays() {
	const overlay = useApp((state) => state.overlay);
	const close = () => setOverlay(undefined);
	switch (overlay?.kind) {
		case undefined:
			return null;
		case "search":
			return <SearchDialog onClose={close} />;
		case "rename":
			return (
				<Dialog title="Rename conversation" onClose={close}>
					<TextForm
						label="Name"
						initial={overlay.title}
						action="Rename"
						onSubmit={(name) => name.trim() && void renameConversation(overlay.path, name)}
						onCancel={close}
					/>
				</Dialog>
			);
		case "delete":
			return (
				<Dialog title="Delete this conversation?" onClose={close}>
					<p className="dialog-text">
						"{overlay.title}" goes to the recycle bin. It also leaves the terminal's Saturn, which shares the
						file.
					</p>
					<div className="dialog-actions">
						<button type="button" className="button" onClick={close}>
							Cancel
						</button>
						<button type="button" className="button danger" onClick={() => void deleteConversation(overlay.path)}>
							Delete
						</button>
					</div>
				</Dialog>
			);
		case "trust": {
			const { key, cwd } = overlay;
			return (
				<Dialog title={`Trust ${folderName(cwd)}?`} onClose={() => void decideTrust(key, cwd, false)}>
					<p className="dialog-text">
						This folder has its own Saturn settings, skills or extensions. Extensions are programs that run on
						your computer, so load them only if you know where the folder comes from.
					</p>
					<p className="dialog-path">{cwd}</p>
					<div className="dialog-actions">
						<button type="button" className="button" onClick={() => void decideTrust(key, cwd, false)}>
							Open without them
						</button>
						<button type="button" className="button primary" onClick={() => void decideTrust(key, cwd, true)}>
							Trust folder
						</button>
					</div>
				</Dialog>
			);
		}
	}
}

interface Result {
	id: string;
	icon: ReactNode;
	title: string;
	detail?: string;
	open: () => void;
}

const MAX_RESULTS = 30;

const ACTIONS: Result[] = [
	{ id: "new", icon: <Plus size={15} />, title: "New conversation", open: newConversation },
	{ id: "folder", icon: <FolderOpen size={15} />, title: "Open folder", open: () => void openFolder() },
	{ id: "plugins", icon: <Blocks size={15} />, title: "Plugins", open: () => show({ kind: "plugins" }) },
	{ id: "settings", icon: <Settings size={15} />, title: "Settings", open: () => show({ kind: "settings" }) },
];

function SearchDialog({ onClose }: { onClose: () => void }) {
	const saved = useApp((state) => state.saved);
	const [query, setQuery] = useState("");
	const [selected, setSelected] = useState(0);
	const listId = useId();
	const results = search(saved ?? [], query);
	const active = Math.min(selected, results.length - 1);

	useEffect(() => {
		document.getElementById(`${listId}-${active}`)?.scrollIntoView({ block: "nearest" });
	}, [active, listId]);

	const open = (result: Result) => {
		onClose();
		result.open();
	};
	const pressKey = (event: KeyboardEvent) => {
		const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
		if (step && results.length > 0) {
			event.preventDefault();
			setSelected((active + step + results.length) % results.length);
		} else if (event.key === "Enter" && results[active]) {
			event.preventDefault();
			open(results[active]);
		}
	};
	return (
		<Dialog title="Search" className="search-dialog" onClose={onClose}>
			<input
				className="search-input"
				autoFocus
				placeholder="Search conversations"
				aria-label="Search conversations"
				role="combobox"
				aria-expanded="true"
				aria-controls={listId}
				aria-activedescendant={results.length > 0 ? `${listId}-${active}` : undefined}
				value={query}
				onChange={(event) => {
					setQuery(event.target.value);
					setSelected(0);
				}}
				onKeyDown={pressKey}
			/>
			<div id={listId} className="search-results" role="listbox" aria-label="Results">
				{results.length === 0 && <p>Nothing matches "{query}".</p>}
				{results.map((result, index) => (
					// biome-ignore lint/a11y/useFocusableInteractive: the focus stays in the search field
					// biome-ignore lint/a11y/useKeyWithClickEvents: the search field handles the keys
					<div
						key={result.id}
						id={`${listId}-${index}`}
						role="option"
						aria-selected={index === active}
						onClick={() => open(result)}
					>
						{result.icon}
						<span>{result.title}</span>
						{result.detail && <small>{result.detail}</small>}
					</div>
				))}
			</div>
		</Dialog>
	);
}

/** Every word must be in the title, the folder or the text. Titles come first. */
function search(saved: ConversationSummary[], query: string): Result[] {
	const words = query.toLowerCase().split(/\s+/u).filter(Boolean);
	const holdsAll = (text: string) => words.every((word) => text.toLowerCase().includes(word));
	const inTitle = saved.filter(({ title }) => holdsAll(title));
	const elsewhere = saved.filter(({ title, cwd, text }) => !holdsAll(title) && holdsAll(`${title} ${cwd} ${text}`));
	const now = Date.now();
	const conversations = [...inTitle, ...elsewhere].slice(0, MAX_RESULTS).map(
		({ path, title, cwd, modified }): Result => ({
			id: path,
			icon: <MessageSquare size={15} />,
			title,
			detail: `${folderName(cwd)}, ${formatAge(modified, now)}`,
			open: () => void openSaved(path),
		}),
	);
	const actions = ACTIONS.filter(({ title }) => holdsAll(title));
	return words.length > 0 ? [...conversations, ...actions] : [...actions, ...conversations];
}
