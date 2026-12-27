import { useState } from "react";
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
import { CommandPalette, type PaletteEntry } from "./elements/command-palette.tsx";
import { Icon } from "./Icon.tsx";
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

interface Result extends PaletteEntry {
	open: () => void;
}

const MAX_RESULTS = 30;

const ACTIONS: Result[] = [
	{
		id: "new",
		icon: <Icon name="plus" />,
		label: "New conversation",
		detail: "Ctrl N",
		group: "Go to",
		open: newConversation,
	},
	{
		id: "folder",
		icon: <Icon name="folder-open" />,
		label: "Open folder",
		group: "Go to",
		open: () => void openFolder(),
	},
	{
		id: "plugins",
		icon: <Icon name="package" />,
		label: "Plugins",
		group: "Go to",
		open: () => show({ kind: "plugins" }),
	},
	{
		id: "settings",
		icon: <Icon name="cog" />,
		label: "Settings",
		detail: "Ctrl ,",
		group: "Go to",
		open: () => show({ kind: "settings" }),
	},
];

function SearchDialog({ onClose }: { onClose: () => void }) {
	const saved = useApp((state) => state.saved);
	const [query, setQuery] = useState("");
	return (
		<Dialog title="Search" isBare className="search-dialog" onClose={onClose}>
			<CommandPalette
				entries={search(saved ?? [], query)}
				query={query}
				placeholder="Search conversations"
				onQueryChange={setQuery}
				onRun={(result) => {
					onClose();
					result.open();
				}}
			/>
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
			icon: <Icon name="chat" />,
			label: title,
			group: "Conversations",
			detail: `${folderName(cwd)}, ${formatAge(modified, now)}`,
			open: () => void openSaved(path),
		}),
	);
	const actions = ACTIONS.filter(({ label }) => holdsAll(label));
	return words.length > 0 ? [...conversations, ...actions] : [...actions, ...conversations];
}
