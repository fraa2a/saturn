import type { ImageContent } from "@earendil-works/pi-ai";
import { ArrowUp, AtSign, DollarSign, Image, Paperclip, Plus, Slash, Square, SquareTerminal, X } from "lucide-react";
import { type ClipboardEvent, type KeyboardEvent, useEffect, useEffectEvent, useId, useRef, useState } from "react";
import { applySuggestion, findToken, type Suggestion, suggest, type Token } from "../lib/completion.ts";
import { shortPath } from "../lib/format.ts";
import { onFileDrag, request } from "../lib/shell.ts";
import { attempt, send, setDraft, stop } from "../state/app.ts";
import type { Conversation } from "../state/conversation.ts";
import { ContextRing } from "./ContextRing.tsx";
import { Menu, MenuItem } from "./Menu.tsx";
import { ModelPicker } from "./ModelPicker.tsx";

export function Composer({ conversation }: { conversation: Conversation }) {
	const { key, draft, cwd, workingSince, sending, agent } = conversation;
	const [images, setImages] = useState<ImageContent[]>([]);
	const [caret, setCaret] = useState(0);
	const [selected, setSelected] = useState(0);
	const [dismissed, setDismissed] = useState<number>();
	const [isDropping, setIsDropping] = useState(false);
	const input = useRef<HTMLTextAreaElement>(null);
	const listId = useId();

	const found = findToken(draft, caret);
	const token = found && found.start !== dismissed ? found : undefined;
	const files = useFiles(cwd, token?.kind === "file");
	const suggestions = token ? suggest(token, conversation.commands, files) : [];
	const active = Math.min(selected, suggestions.length - 1);

	const isWorking = workingSince !== undefined || sending !== undefined;
	const canSend = (draft.trim() !== "" || images.length > 0) && agent.kind === "ready" && !sending;

	useEffect(() => {
		input.current?.focus();
	}, []);

	const write = (text: string, position: number) => {
		setDraft(key, text);
		setCaret(position);
		setSelected(0);
		// After React wrote the new text into the field.
		requestAnimationFrame(() => {
			input.current?.focus();
			input.current?.setSelectionRange(position, position);
		});
	};

	const insert = (text: string) => {
		const position = input.current?.selectionStart ?? draft.length;
		const before = draft.slice(0, position);
		const space = before && !/\s$/u.test(before) ? " " : "";
		setDismissed(undefined);
		write(before + space + text + draft.slice(position), position + space.length + text.length);
	};

	const choose = (chosenToken: Token, suggestion: Suggestion) => {
		const changed = applySuggestion(draft, chosenToken, suggestion);
		write(changed.text, changed.caret);
	};

	const submit = () => {
		if (!canSend) return;
		void send(key, draft.trim(), images);
		setImages([]);
	};

	/** Pictures go with the message. Other files are named in it, for the agent to open. */
	const attach = async (paths: string[]) => {
		const names: string[] = [];
		for (const path of paths) {
			const image = await attempt(request("readImage", path));
			if (image) setImages((current) => [...current, { type: "image", ...image }]);
			else names.push(`@${shortPath(path, cwd)}`);
		}
		if (names.length > 0) insert(`${names.join(" ")} `);
	};

	const paste = (event: ClipboardEvent) => {
		const pasted = [...event.clipboardData.files];
		if (pasted.length === 0) return;
		event.preventDefault();
		void attempt(request("copiedFiles")).then(async (paths = []) => {
			if (paths.length > 0) return attach(paths);
			// A copied picture is not a file.
			const pictures = await Promise.all(pasted.filter(({ type }) => type.startsWith("image/")).map(readPicture));
			setImages((current) => [...current, ...pictures]);
		});
	};

	const drag = useEffectEvent((event: "over" | "left" | { dropped: string[] }) => {
		setIsDropping(event === "over");
		if (typeof event === "object") void attach(event.dropped);
	});
	useEffect(() => onFileDrag(drag), []);

	const pressKey = (event: KeyboardEvent) => {
		// Enter that ends the typing of a composed character is not a command.
		if (event.nativeEvent.isComposing || event.keyCode === 229) return;
		if (token && suggestions.length > 0) {
			const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
			if (step) {
				event.preventDefault();
				setSelected((active + step + suggestions.length) % suggestions.length);
				return;
			}
			if (event.key === "Enter" || event.key === "Tab") {
				event.preventDefault();
				choose(token, suggestions[active]!);
				return;
			}
			if (event.key === "Escape") {
				event.preventDefault();
				setDismissed(token.start);
				return;
			}
		}
		if (event.key === "Enter" && !event.shiftKey) {
			event.preventDefault();
			submit();
		} else if (event.key === "Escape" && isWorking) {
			event.preventDefault();
			void stop(key);
		}
	};

	return (
		<div className="composer-area">
			{token && suggestions.length > 0 && (
				<Suggestions
					id={listId}
					suggestions={suggestions}
					active={active}
					onChoose={(suggestion) => choose(token, suggestion)}
				/>
			)}
			<div className="composer" data-dropping={isDropping}>
				{images.length > 0 && (
					<div className="attachments">
						{images.map((image, index) => (
							<div className="attachment" key={image.data.slice(-64)}>
								<img src={`data:${image.mimeType};base64,${image.data}`} alt={`Attachment ${index + 1}`} />
								<button
									type="button"
									aria-label={`Remove attachment ${index + 1}`}
									onClick={() => setImages(images.filter((other) => other !== image))}
								>
									<X size={12} />
								</button>
							</div>
						))}
					</div>
				)}
				<textarea
					ref={input}
					value={draft}
					rows={1}
					placeholder={
						isWorking ? "Add to the work under way" : "Ask anything, @ for files, / for commands, $ for skills"
					}
					aria-label="Message"
					role="combobox"
					aria-expanded={suggestions.length > 0}
					aria-controls={listId}
					aria-autocomplete="list"
					aria-activedescendant={suggestions.length > 0 ? `${listId}-${active}` : undefined}
					onChange={(event) => {
						setDraft(key, event.target.value);
						setCaret(event.target.selectionStart);
						setSelected(0);
						if (!findToken(event.target.value, event.target.selectionStart)) setDismissed(undefined);
					}}
					onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
					onKeyDown={pressKey}
					onPaste={paste}
				/>
				<div className="composer-bar">
					<Menu label="Add to the message" button={<Plus size={17} />}>
						<MenuItem
							icon={<Paperclip size={15} />}
							onSelect={() => void attempt(request("chooseFiles", cwd)).then((paths) => attach(paths ?? []))}
						>
							Attach files or pictures
						</MenuItem>
						<MenuItem icon={<AtSign size={15} />} hint="@" onSelect={() => insert("@")}>
							Mention a project file
						</MenuItem>
						<MenuItem icon={<DollarSign size={15} />} hint="$" onSelect={() => insert("$")}>
							Use a skill
						</MenuItem>
						<MenuItem icon={<Slash size={15} />} hint="/" disabled={draft !== ""} onSelect={() => insert("/")}>
							Run a command of Saturn
						</MenuItem>
						<MenuItem
							icon={<SquareTerminal size={15} />}
							hint="!"
							disabled={draft !== ""}
							onSelect={() => insert("!")}
						>
							Run a shell command
						</MenuItem>
					</Menu>
					<ModelPicker conversation={conversation} />
					<span className="spacer" />
					<ContextRing conversation={conversation} />
					{isWorking && (
						<button
							type="button"
							className="round-button stop"
							title="Stop (Esc)"
							aria-label="Stop"
							onClick={() => void stop(key)}
						>
							<Square size={11} fill="currentColor" />
						</button>
					)}
					{(!isWorking || draft.trim() !== "") && (
						<button
							type="button"
							className="round-button send"
							title={isWorking ? "Send to the work under way (Enter)" : "Send (Enter)"}
							aria-label="Send"
							disabled={!canSend}
							onClick={submit}
						>
							<ArrowUp size={17} />
						</button>
					)}
				</div>
				{isDropping && (
					<div className="drop-hint">
						<Image size={18} /> Drop to add to the message
					</div>
				)}
			</div>
		</div>
	);
}

interface SuggestionsProps {
	id: string;
	suggestions: Suggestion[];
	active: number;
	onChoose: (suggestion: Suggestion) => void;
}

function Suggestions({ id, suggestions, active, onChoose }: SuggestionsProps) {
	const list = useRef<HTMLDivElement>(null);
	useEffect(() => {
		list.current?.children[active]?.scrollIntoView({ block: "nearest" });
	}, [active]);
	return (
		<div ref={list} id={id} className="suggestions" role="listbox" aria-label="Suggestions">
			{suggestions.map((suggestion, index) => (
				// biome-ignore lint/a11y/useFocusableInteractive: the focus stays in the text field
				// biome-ignore lint/a11y/useKeyWithClickEvents: the text field handles the keys
				<div
					key={suggestion.id}
					id={`${id}-${index}`}
					role="option"
					aria-selected={index === active}
					onMouseDown={(event) => event.preventDefault()}
					onClick={() => onChoose(suggestion)}
				>
					<span>{suggestion.label}</span>
					{suggestion.detail && <small>{suggestion.detail}</small>}
				</div>
			))}
		</div>
	);
}

/** The project's files, read again at each new mention. */
function useFiles(cwd: string, isNeeded: boolean): string[] {
	const [files, setFiles] = useState<string[]>([]);
	useEffect(() => {
		if (isNeeded) void request("listFiles", cwd).then(setFiles);
	}, [cwd, isNeeded]);
	return files;
}

function readPicture(file: File): Promise<ImageContent> {
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () =>
			resolve({ type: "image", mimeType: file.type, data: String(reader.result).split(",", 2)[1]! });
		reader.onerror = () => reject(reader.error);
		reader.readAsDataURL(file);
	});
}
