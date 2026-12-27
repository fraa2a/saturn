import { useId, useRef, useState } from "react";
import { rank } from "../lib/completion.ts";
import { formatTokens } from "../lib/format.ts";
import { request } from "../lib/shell.ts";
import { attempt, setModel, setThinkingLevel, show, toast } from "../state/app.ts";
import type { AgentModel, Conversation, ThinkingLevel } from "../state/conversation.ts";
import { CommandPalette } from "./elements/command-palette.tsx";
import { ComposerModelTrigger } from "./elements/composer.tsx";
import { Segmented } from "./elements/segmented.tsx";
import { GroupLabel } from "./elements/surfaces.tsx";
import { Icon } from "./Icon.tsx";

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

	if (agent.kind === "starting" && !model)
		return <span className="px-3 text-[13px] text-muted-foreground">Starting</span>;
	if (models.length === 0) {
		return (
			<button
				type="button"
				className="h-8 rounded-full px-3 text-[13px] text-amber-400 transition-colors hover:bg-foreground/[0.09]"
				onClick={() => show({ kind: "settings" })}
			>
				Connect a provider
			</button>
		);
	}
	return (
		<>
			<ComposerModelTrigger
				model={model?.name ?? "Choose a model"}
				level={model && hasThinking ? LEVEL_NAMES[thinkingLevel] : undefined}
				title="Model and thinking"
				aria-haspopup="dialog"
				aria-expanded={open}
				commandfor={id}
				command="toggle-popover"
			/>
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
							<div className="flex flex-col gap-2 border-border/60 border-t p-3">
								<GroupLabel>Thinking</GroupLabel>
								<Segmented
									label="Thinking"
									options={thinkingLevels.map((level) => ({ value: level, label: LEVEL_NAMES[level] }))}
									value={thinkingLevel}
									onSelect={(level) => void setThinkingLevel(key, level)}
								/>
							</div>
						)}
						{model && (
							<button
								type="button"
								className="w-full border-border/60 border-t px-4 py-2.5 text-muted-foreground text-xs transition-colors hover:bg-foreground/[0.04] hover:text-foreground"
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
	const [query, setQuery] = useState("");
	const shown = query ? rank(models, query, ({ provider, name }) => `${provider}/${name}`) : models;
	const entries = shown.map((model) => ({
		id: idOf(model),
		label: model.name,
		group: query ? "Models" : model.provider,
		icon: current && idOf(model) === idOf(current) && <Icon name="check" className="size-4 text-primary" />,
		detail: query ? model.provider : describeModel(model),
		model,
	}));
	return (
		<CommandPalette
			entries={entries}
			query={query}
			placeholder="Search models"
			selectedId={current && idOf(current)}
			className="max-h-[min(380px,46vh)]"
			onQueryChange={setQuery}
			onRun={({ model }) => onChoose(model)}
		/>
	);
}

function idOf({ provider, id }: AgentModel): string {
	return `${provider}/${id}`;
}

/** Its context window and, where it is paid by use, the price of a million tokens in and out. */
function describeModel({ contextWindow, cost }: AgentModel): string {
	const price = cost.output > 0 ? `, $${cost.input}/$${cost.output}` : "";
	return formatTokens(contextWindow) + price;
}
