import { FolderOpen, LogOut, Search } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import type { Account, Preferences, SignInStep } from "../../shared/api.ts";
import { request } from "../lib/shell.ts";
import { attempt, clearSignIn, messageOf, restartIdleAgents, toast, useApp } from "../state/app.ts";
import { Dialog } from "./Dialog.tsx";
import { TextForm } from "./QuestionDialog.tsx";
import { CopyButton } from "./TurnView.tsx";

/** Shown before a search: the providers most people have. */
const COMMON = new Set([
	"openai",
	"openai-codex",
	"anthropic",
	"google",
	"github-copilot",
	"openrouter",
	"xai",
	"mistral",
]);

const CONNECTIONS: Record<NonNullable<Account["connected"]>, string> = {
	account: "Signed in",
	api_key: "API key saved",
	environment: "From your environment",
};

export function SettingsPage() {
	const info = useApp((state) => state.info);
	return (
		<div className="page">
			<div className="page-column">
				<Accounts />
				<Behaviour />
				<section>
					<h2>About</h2>
					<div className="setting">
						<div>
							<h3>Saturn {info?.version}</h3>
							<p>
								Built on Pi {info?.agentVersion}. Conversations, accounts and settings are shared with the terminal.
							</p>
						</div>
						{info && (
							<button
								type="button"
								className="button"
								onClick={() => void attempt(request("openPath", info.dataFolder))}
							>
								<FolderOpen size={15} />
								Open data folder
							</button>
						)}
					</div>
				</section>
			</div>
		</div>
	);
}

function Accounts() {
	const [accounts, setAccounts] = useState<Account[]>();
	const [query, setQuery] = useState("");
	const [signingIn, setSigningIn] = useState<Account>();
	const refresh = useCallback(async () => {
		const found = await attempt(request("listAccounts"));
		if (found) setAccounts(found);
	}, []);
	useEffect(() => void refresh(), [refresh]);

	const signIn = async (account: Account, method: "account" | "api_key") => {
		clearSignIn();
		setSigningIn(account);
		try {
			await request("signIn", account.id, method);
			toast("info", `${account.name} is connected.`);
			restartIdleAgents();
		} catch (error) {
			const message = messageOf(error);
			if (!/cancel|abort/iu.test(message)) toast("error", message);
		}
		setSigningIn(undefined);
		await refresh();
	};
	const signOut = async (account: Account) => {
		await attempt(request("signOut", account.id));
		restartIdleAgents();
		await refresh();
	};

	const wanted = query.trim().toLowerCase();
	const shown = accounts
		?.filter(({ id, name, connected }) =>
			wanted ? `${id} ${name}`.toLowerCase().includes(wanted) : connected || COMMON.has(id),
		)
		.sort((a, b) => Number(b.connected !== undefined) - Number(a.connected !== undefined));
	return (
		<section>
			<div className="section-head">
				<h2>Providers</h2>
				<label className="search-field">
					<Search size={14} />
					<input
						type="search"
						placeholder={accounts ? `Search all ${accounts.length}` : "Search"}
						aria-label="Search providers"
						value={query}
						onChange={(event) => setQuery(event.target.value)}
					/>
				</label>
			</div>
			<p className="section-note">
				Claude Code needs no sign-in here: with its program installed and signed in, its models appear on their own.
			</p>
			{!shown && <div className="page-skeleton" aria-hidden="true" />}
			{shown?.length === 0 && <p className="section-note">No provider matches "{query}".</p>}
			{shown?.map((account) => (
				<div className="setting" key={account.id}>
					<div>
						<h3>{account.name}</h3>
						<p data-connected={account.connected !== undefined}>
							{account.connected ? CONNECTIONS[account.connected] : "Not connected"}
						</p>
					</div>
					{account.connected && account.connected !== "environment" ? (
						<button type="button" className="button" onClick={() => void signOut(account)}>
							<LogOut size={15} />
							Sign out
						</button>
					) : (
						<div className="setting-actions">
							{account.canUseKey && (
								<button type="button" className="button" onClick={() => void signIn(account, "api_key")}>
									Use API key
								</button>
							)}
							{account.canSignIn && (
								<button
									type="button"
									className="button primary"
									onClick={() => void signIn(account, "account")}
								>
									Sign in
								</button>
							)}
						</div>
					)}
				</div>
			))}
			{signingIn && <SignInDialog account={signingIn} />}
		</section>
	);
}

function SignInDialog({ account }: { account: Account }) {
	const steps = useApp((state) => state.signIn);
	const [answered, setAnswered] = useState<string[]>([]);
	const cancel = () => void request("cancelSignIn");
	const answer = (id: string, value: string) => {
		setAnswered([...answered, id]);
		void request("answerSignIn", id, value);
	};
	const open = steps.filter((step) => !("id" in step) || !answered.includes(step.id));
	const question = open.find((step) => step.kind === "ask" || step.kind === "choose");
	return (
		<Dialog title={`Connect ${account.name}`} onClose={cancel}>
			{open.length === 0 && <p className="dialog-text">Contacting {account.name}</p>}
			{open.map((step, index) => (
				// biome-ignore lint/suspicious/noArrayIndexKey: steps only ever follow each other
				<SignInNotice key={index} step={step} />
			))}
			{question?.kind === "choose" && (
				<>
					<p className="dialog-text">{question.message}</p>
					<div className="choices">
						{question.options.map(({ id, label, description }) => (
							<button type="button" key={id} onClick={() => answer(question.id, id)}>
								{label}
								{description && <small>{description}</small>}
							</button>
						))}
					</div>
				</>
			)}
			{question?.kind === "ask" ? (
				<>
					<p className="dialog-text">{question.message}</p>
					<TextForm
						key={question.id}
						label={question.message}
						placeholder={question.placeholder}
						secret={question.secret}
						action="Continue"
						onSubmit={(value) => answer(question.id, value)}
						onCancel={cancel}
					/>
				</>
			) : (
				<div className="dialog-actions">
					<button type="button" className="button" onClick={cancel}>
						Cancel
					</button>
				</div>
			)}
		</Dialog>
	);
}

function SignInNotice({ step }: { step: SignInStep }) {
	switch (step.kind) {
		case "browser":
			return <BrowserStep url={step.url} text={step.instructions ?? "Finish signing in in your browser."} />;
		case "code":
			return (
				<>
					<BrowserStep url={step.url} text="Enter this code in your browser:" />
					<p className="sign-in-code">
						{step.code}
						<CopyButton text={step.code} label="Copy code" />
					</p>
				</>
			);
		case "info":
			return <p className="dialog-text">{step.message}</p>;
		default:
			return null;
	}
}

function BrowserStep({ url, text }: { url: string; text: string }) {
	useEffect(() => void request("openLink", url), [url]);
	return (
		<p className="dialog-text">
			{text}{" "}
			<a href={url} target="_blank" rel="noreferrer">
				Open the page again
			</a>
		</p>
	);
}

const TRUST: { value: Preferences["projectTrust"]; label: string }[] = [
	{ value: "ask", label: "Ask" },
	{ value: "always", label: "Always" },
	{ value: "never", label: "Never" },
];

function Behaviour() {
	const [preferences, setPreferences] = useState<Preferences>();
	useEffect(() => void attempt(request("getPreferences")).then(setPreferences), []);
	if (!preferences) return null;
	const change = (changed: Partial<Preferences>) => {
		const next = { ...preferences, ...changed };
		setPreferences(next);
		void attempt(request("setPreferences", next));
	};
	return (
		<section>
			<h2>Conversations</h2>
			<p className="section-note">These apply to conversations opened from now on.</p>
			<label className="setting">
				<div>
					<h3>Summarize long conversations</h3>
					<p>When the context window is nearly full, earlier messages become a summary.</p>
				</div>
				<input
					type="checkbox"
					className="switch"
					checked={preferences.autoCompaction}
					onChange={(event) => change({ autoCompaction: event.target.checked })}
				/>
			</label>
			<label className="setting">
				<div>
					<h3>Try again when a provider is busy</h3>
					<p>Requests that fail for a passing reason are sent again after a pause.</p>
				</div>
				<input
					type="checkbox"
					className="switch"
					checked={preferences.autoRetry}
					onChange={(event) => change({ autoRetry: event.target.checked })}
				/>
			</label>
			<fieldset className="setting">
				<div>
					<h3>Trust new folders</h3>
					<p>Whether to load settings, skills and extensions that come with a folder.</p>
				</div>
				<div className="segments">
					{TRUST.map(({ value, label }) => (
						<label key={value}>
							<input
								type="radio"
								name="trust"
								checked={preferences.projectTrust === value}
								onChange={() => change({ projectTrust: value })}
							/>
							<span>{label}</span>
						</label>
					))}
				</div>
			</fieldset>
		</section>
	);
}
