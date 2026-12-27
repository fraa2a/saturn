import { useCallback, useEffect, useState } from "react";
import type { InstalledPlugin } from "../../shared/api.ts";
import { request } from "../lib/shell.ts";
import { attempt, messageOf, restartIdleAgents, toast, useApp } from "../state/app.ts";
import type { SlashCommand } from "../state/conversation.ts";
import { Dialog } from "./Dialog.tsx";
import { Icon } from "./Icon.tsx";

export function PluginsPage() {
	// The folder last worked in decides which project plugins and skills count.
	const conversation = useApp((state) => Object.values(state.open).findLast(({ agent }) => agent.kind === "ready"));
	const home = useApp((state) => state.info?.home);
	const cwd = conversation?.cwd ?? home;
	const [plugins, setPlugins] = useState<InstalledPlugin[]>();
	const [isAdding, setIsAdding] = useState(false);
	const [removing, setRemoving] = useState<string>();

	const refresh = useCallback(async () => {
		if (!cwd) return;
		const found = await attempt(request("listPlugins", cwd));
		if (found) setPlugins(found);
	}, [cwd]);
	useEffect(() => void refresh(), [refresh]);

	const remove = async (source: string) => {
		setRemoving(source);
		await attempt(request("removePlugin", source));
		setRemoving(undefined);
		restartIdleAgents();
		await refresh();
	};

	const commands = conversation?.commands ?? [];
	return (
		<div className="page">
			<div className="page-column">
				<section>
					<div className="section-head">
						<h2>Plugins</h2>
						<button type="button" className="button primary" onClick={() => setIsAdding(true)}>
							<Icon name="plus" size={15} />
							Add plugin
						</button>
					</div>
					<p className="section-note">Packages of extensions, skills and prompts, shared with the terminal.</p>
					{!plugins && <div className="page-skeleton" aria-hidden="true" />}
					{plugins?.length === 0 && (
						<div className="page-empty">
							<Icon name="package" size={22} />
							<p>No plugins yet. Add one from npm, a Git repository or a folder on this computer.</p>
						</div>
					)}
					{plugins?.map(({ source, scope, installed }) => (
						<div className="setting" key={`${scope} ${source}`}>
							<div>
								<h3 className="code">{source}</h3>
								<p>
									{scope === "user" ? "For all projects" : "For this project"}
									{!installed && ", not installed yet"}
								</p>
							</div>
							{scope === "user" && (
								<button
									type="button"
									className="button"
									disabled={removing !== undefined}
									onClick={() => void remove(source)}
								>
									<Icon name="trash" size={15} />
									{removing === source ? "Removing" : "Remove"}
								</button>
							)}
						</div>
					))}
				</section>
				<CommandList
					title="Skills"
					note="Write their name after $ in a message."
					sign="$"
					commands={commands.filter(({ source }) => source === "skill")}
				/>
				<CommandList
					title="Commands"
					note="Write their name after / at the start of a message."
					sign="/"
					commands={commands.filter(({ source }) => source !== "skill")}
				/>
			</div>
			{isAdding && (
				<AddPluginDialog
					onClose={() => setIsAdding(false)}
					onAdded={() => {
						setIsAdding(false);
						restartIdleAgents();
						void refresh();
					}}
				/>
			)}
		</div>
	);
}

function CommandList({
	title,
	note,
	sign,
	commands,
}: {
	title: string;
	note: string;
	sign: string;
	commands: SlashCommand[];
}) {
	if (commands.length === 0) return null;
	return (
		<section>
			<h2>{title}</h2>
			<p className="section-note">{note}</p>
			<dl className="command-list">
				{commands.map(({ name, description }) => (
					<div key={name}>
						<dt>
							{sign}
							{name}
						</dt>
						<dd title={description}>{description}</dd>
					</div>
				))}
			</dl>
		</section>
	);
}

function AddPluginDialog({ onClose, onAdded }: { onClose: () => void; onAdded: () => void }) {
	const [source, setSource] = useState("");
	const [isInstalling, setIsInstalling] = useState(false);
	const [problem, setProblem] = useState("");
	const install = async () => {
		setProblem("");
		setIsInstalling(true);
		try {
			await request("installPlugin", source.trim());
			toast("info", `${source.trim()} is installed.`);
			onAdded();
		} catch (error) {
			setProblem(messageOf(error));
			setIsInstalling(false);
		}
	};
	return (
		<Dialog title="Add plugin" onClose={() => !isInstalling && onClose()}>
			<p className="dialog-text">
				Extensions in a plugin are programs that run on your computer. Install only what you trust.
			</p>
			<form
				onSubmit={(event) => {
					event.preventDefault();
					void install();
				}}
			>
				<input
					className="field"
					autoFocus
					placeholder="npm:name, git:github.com/owner/repository or a folder"
					aria-label="Plugin source"
					aria-describedby="plugin-problem"
					spellCheck={false}
					disabled={isInstalling}
					value={source}
					onChange={(event) => setSource(event.target.value)}
				/>
				<p id="plugin-problem" className="field-problem" role="alert">
					{problem}
				</p>
				<div className="dialog-actions">
					<button type="button" className="button" disabled={isInstalling} onClick={onClose}>
						Cancel
					</button>
					<button type="submit" className="button primary" disabled={isInstalling || !source.trim()}>
						{isInstalling ? "Installing" : "Install"}
					</button>
				</div>
			</form>
		</Dialog>
	);
}
