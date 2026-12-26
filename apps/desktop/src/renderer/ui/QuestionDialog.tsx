import type { RpcExtensionUIResponse } from "@earendil-works/pi-coding-agent";
import { useState } from "react";
import { answerQuestion } from "../state/app.ts";
import type { Conversation, Question } from "../state/conversation.ts";
import { Dialog } from "./Dialog.tsx";

/** What an extension, or a tool that needs permission, asks before the agent goes on. */
export function QuestionDialog({ conversation, question }: { conversation: Conversation; question: Question }) {
	const { id } = question;
	const answer = (response: RpcExtensionUIResponse) => answerQuestion(conversation.key, response);
	const cancel = () => answer({ type: "extension_ui_response", id, cancelled: true });
	const reply = (value: string) => answer({ type: "extension_ui_response", id, value });
	return (
		<Dialog title={question.title} onClose={cancel}>
			{question.method === "confirm" && (
				<>
					<p className="dialog-text">{question.message}</p>
					<div className="dialog-actions">
						<button
							type="button"
							className="button"
							onClick={() => answer({ type: "extension_ui_response", id, confirmed: false })}
						>
							No
						</button>
						<button
							type="button"
							className="button primary"
							onClick={() => answer({ type: "extension_ui_response", id, confirmed: true })}
						>
							Yes
						</button>
					</div>
				</>
			)}
			{question.method === "select" && (
				<div className="choices">
					{question.options.map((option) => (
						<button type="button" key={option} onClick={() => reply(option)}>
							{option}
						</button>
					))}
				</div>
			)}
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
