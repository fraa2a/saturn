import { Check, ChevronDown } from "lucide-react";
import { type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import { rank } from "../lib/completion.ts";
import { formatTokens } from "../lib/format.ts";
import { request } from "../lib/shell.ts";
import { attempt, setModel, setThinkingLevel, show, toast } from "../state/app.ts";
import type { AgentModel, Conversation, ThinkingLevel } from "../state/conversation.ts";

export const LEVEL_NAMES: Record<ThinkingLevel, string> = {
	off: "Off",
	minimal: "Minimal",
	low: "Low",
	medium: "Medium",
	high: "High",
	xhigh: "Extra high",
	max: "Max",
};

export function ModelPicker({ conversation }: { conversation: Conversation }) {
	const { key, agent, model, models, thinkingLevel, thinkingLevels } = conversation;
	const id = useId();
	const [open, setOpen] = useState(false);
	const popover = useRef<HTMLDivElement>(null);
	const hasThinking = thinkingLevels.some((level) => level !== "off");

	if (agent.kind === "starting" && !model) return <span className="picker-loading">Starting</span>;
	if (models.length === 0) {
		return (
			<button type="button" className="picker-button" data-attention onClick={() => show({ kind: "settings" })}>
				Connect a provider
			</button>
		);
	}
	return (
		<>
			<button
				type="button"
				className="picker-button"
				title="Model and thinking"
				aria-haspopup="dialog"
				aria-expanded={open}
				commandfor={id}
				command="toggle-popover"
			>
				<span className="picker-model">{model?.name ?? "Choose a model"}</span>
				{model && hasThinking && <span className="picker-level">{LEVEL_NAMES[thinkingLevel]}</span>}
				<ChevronDown size={13} />
			</button>
			<div
				ref={popover}
				id={id}
				popover="auto"
				role="dialog"
				aria-label="Model and thinking"
				className="menu picker"
				onToggle={(event) => setOpen(event.newState === "open")}
			>
				{open && (
					<>
						<ModelList
							models={models}
							current={model}
							onChoose={(chosen) => {
								popover.current?.hidePopover();
								void setModel(key, chosen);
							}}
						/>
						{hasThinking && (
							<fieldset className="levels">
								<legend>Thinking</legend>
								<div>
									{thinkingLevels.map((level) => (
										<label key={level}>
											<input
												type="radio"
												name={`${id}-level`}
												checked={level === thinkingLevel}
												onChange={() => void setThinkingLevel(key, level)}
											/>
											<span>{LEVEL_NAMES[level]}</span>
										</label>
									))}
								</div>
							</fieldset>
						)}
						{model && (
							<button
								type="button"
								className="picker-default"
								onClick={() => {
									popover.current?.hidePopover();
									void attempt(
										request("setDefaultModel", model.provider, model.id).then(() =>
											toast("info", `New conversations start with ${model.name}.`),
										),
									);
								}}
							>
								Use {model.name} for new conversations
							</button>
						)}
					</>
				)}
			</div>
		</>
	);
}

interface ModelListProps {
	models: AgentModel[];
	current?: AgentModel;
	onChoose: (model: AgentModel) => void;
}

function ModelList({ models, current, onChoose }: ModelListProps) {
	const isCurrent = (model: AgentModel) => model.id === current?.id && model.provider === current.provider;
	const [query, setQuery] = useState("");
	const [selected, setSelected] = useState(() => Math.max(0, models.findIndex(isCurrent)));
	const list = useRef<HTMLDivElement>(null);
	const input = useRef<HTMLInputElement>(null);
	const listId = useId();
	const shown = query ? rank(models, query, ({ provider, name }) => `${provider}/${name}`) : models;
	const active = Math.min(selected, shown.length - 1);

	useEffect(() => {
		input.current?.focus();
	}, []);
	useEffect(() => {
		document.getElementById(`${listId}-${active}`)?.scrollIntoView({ block: "nearest" });
	}, [active, listId]);

	const pressKey = (event: KeyboardEvent) => {
		const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
		if (step && shown.length > 0) {
			event.preventDefault();
			setSelected((active + step + shown.length) % shown.length);
		} else if (event.key === "Enter" && shown[active]) {
			event.preventDefault();
			onChoose(shown[active]);
		}
	};

	return (
		<>
			<input
				ref={input}
				className="picker-search"
				placeholder="Search models"
				aria-label="Search models"
				role="combobox"
				aria-expanded="true"
				aria-controls={listId}
				aria-activedescendant={shown.length > 0 ? `${listId}-${active}` : undefined}
				value={query}
				onChange={(event) => {
					setQuery(event.target.value);
					setSelected(0);
				}}
				onKeyDown={pressKey}
			/>
			<div ref={list} id={listId} className="model-list" role="listbox" aria-label="Models">
				{shown.length === 0 && <p>No model matches.</p>}
				{shown.map((model, index) => (
					// biome-ignore lint/a11y/useFocusableInteractive: the focus stays in the search field
					// biome-ignore lint/a11y/useKeyWithClickEvents: the search field handles the keys
					<div
						key={`${model.provider}/${model.id}`}
						id={`${listId}-${index}`}
						role="option"
						aria-selected={index === active}
						data-heading={!query && model.provider !== shown[index - 1]?.provider ? model.provider : undefined}
						onClick={() => onChoose(model)}
					>
						<span className="model-check">{isCurrent(model) && <Check size={14} />}</span>
						<span>{model.name}</span>
						<small>{query ? model.provider : formatTokens(model.contextWindow)}</small>
					</div>
				))}
			</div>
		</>
	);
}
