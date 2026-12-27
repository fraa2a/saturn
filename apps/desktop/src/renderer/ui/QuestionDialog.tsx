import type { RpcExtensionUIResponse } from "@earendil-works/pi-coding-agent";
import { useState } from "react";
import { answerQuestion } from "../state/app.ts";
import type { Conversation, Question } from "../state/conversation.ts";
import { Dialog } from "./Dialog.tsx";
import { ApprovalCard } from "./elements/approval-card.tsx";
import { OptionList, type OptionListOption } from "./elements/option-list.tsx";
import { Markdown } from "./Markdown.tsx";

const PERMISSION = ["Allow", "Deny"];

/** What an extension, or a tool that needs permission, asks before the agent goes on. */
export function QuestionDialog({ conversation, question }: { conversation: Conversation; question: Question }) {
	const { id } = question;
	const answer = (response: RpcExtensionUIResponse) => answerQuestion(conversation.key, response);
	const cancel = () => answer({ type: "extension_ui_response", id, cancelled: true });
	const [title, ...details] = question.title.split("\n");
	const about = details.join("\n").trim();
	const reply = (value: string) => answer({ type: "extension_ui_response", id, value });
	if (question.method === "confirm") {
		const confirm = (confirmed: boolean) => answer({ type: "extension_ui_response", id, confirmed });
		return (
			<Dialog title={title!} isBare onClose={cancel}>
				<ApprovalCard
					title={title!}
					description={<Markdown text={[about, question.message].filter(Boolean).join("\n\n")} />}
					allowLabel="Yes"
					denyLabel="No"
					onAllow={() => confirm(true)}
					onDeny={() => confirm(false)}
				/>
			</Dialog>
		);
	}
	if (question.method === "select" && PERMISSION.every((option, index) => question.options[index] === option)) {
		// "Claude Code wants to run Bash: git push", then its path and the reason it asks.
		const [, wish = title!, command] = /^(.+? wants to run \S+): (.+)$/u.exec(title!) ?? [];
		return (
			<Dialog title={title!} isBare onClose={cancel}>
				<ApprovalCard
					title={wish}
					subtitle={command && about}
					command={command}
					description={!command && about && <Markdown text={about} />}
					allowLabel="Allow"
					denyLabel="Deny"
					onAllow={() => reply("Allow")}
					onDeny={() => reply("Deny")}
				/>
			</Dialog>
		);
	}
	return (
		<Dialog title={title!} onClose={cancel}>
			{about && <p className="dialog-text">{about}</p>}
			{question.method === "select" && <OptionList options={question.options.map(readOption)} onPick={reply} />}
			{question.method === "input" && (
				<TextForm
					label={question.title}
					placeholder={question.placeholder}
					action="Continue"
					onSubmit={reply}
					onCancel={cancel}
				/>
			)}
			{question.method === "editor" && (
				<TextForm
					label={question.title}
					initial={question.prefill}
					multiline
					action="Continue"
					onSubmit={reply}
					onCancel={cancel}
				/>
			)}
		</Dialog>
	);
}

/** An option may hold a mark, when several can be chosen, and an explanation after its name. */
const OPTION = /^(?:\[([ x])\] )?([^:\n]{1,60})(?:: (.+))?$/su;

function readOption(text: string): OptionListOption {
	const [, mark, label = text, description] = OPTION.exec(text) ?? [];
	return { id: text, label, description, isChecked: mark === undefined ? undefined : mark === "x" };
}

interface TextFormProps {
	label: string;
	action: string;
	initial?: string;
	placeholder?: string;
	secret?: boolean;
	multiline?: boolean;
	onSubmit: (value: string) => void;
	onCancel: () => void;
}

export function TextForm(props: TextFormProps) {
	const { label, action, initial = "", placeholder, secret, multiline, onSubmit, onCancel } = props;
	const [value, setValue] = useState(initial);
	const field = {
		value,
		placeholder,
		"aria-label": label,
		autoFocus: true,
		onChange: (event: { target: { value: string } }) => setValue(event.target.value),
	};
	return (
		<form
			onSubmit={(event) => {
				event.preventDefault();
				onSubmit(value);
			}}
		>
			{multiline ? (
				<textarea className="field tall" {...field} />
			) : (
				<input
					className="field"
					type={secret ? "password" : "text"}
					autoComplete="off"
					spellCheck={false}
					{...field}
				/>
			)}
			<div className="dialog-actions">
				<button type="button" className="button" onClick={onCancel}>
					Cancel
				</button>
				<button type="submit" className="button primary">
					{action}
				</button>
			</div>
		</form>
	);
}
