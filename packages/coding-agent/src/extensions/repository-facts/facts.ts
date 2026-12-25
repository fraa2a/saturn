// Turns what sessions observe into facts: several sessions must confirm one, and two that contradict it drop it.

import type { Observation } from "./observe.ts";

/** Sessions that must agree before a fact is used. */
export const CONFIRMATIONS = 3;
const CONTRADICTIONS = 2;
const MAX_REPAIRS = 4;
const MAX_COMMANDS = 5;
/** Candidates nobody confirms are dropped beyond this number, the oldest first. */
const MAX_CANDIDATES = 40;

export interface Fact {
	/** `repair`: `broken` cannot be started here and `form` can. `command`: a whole test, build or check that works. */
	kind: "repair" | "command";
	form: string;
	broken?: string;
	error?: string;
	/** Sessions that saw it, until there are enough. */
	confirmedBy: string[];
	/** Sessions in a row that saw the opposite. */
	contradictedBy: string[];
	/** Whether the brain has it. */
	saved: boolean;
}

export interface FactFile {
	facts: Record<string, Fact>;
	/** Facts the user removed. They are not learned again. */
	forgotten: string[];
}

/** A file without facts. */
export function emptyFacts(): FactFile {
	return { facts: {}, forgotten: [] };
}

/** Whether enough sessions saw the fact. */
export function isConfirmed(fact: Fact): boolean {
	return fact.confirmedBy.length >= CONFIRMATIONS;
}

/** One session's observations, turned into changes to the facts. */
export class SessionFacts {
	/** Programs that did not start, by tool: a later way that works repairs them. */
	private readonly missing = new Map<string, { form: string; error: string }>();
	private readonly seen = new Set<string>();

	/** The change an observation makes, or undefined when this session already made it or it says nothing. */
	fold(observation: Observation, session: string): ((file: FactFile) => Fact[]) | undefined {
		const { form, tool } = observation;
		const key = `${observation.kind} ${form}`;
		if (observation.kind === "missing") {
			this.missing.set(tool, { form, error: observation.error });
			if (this.seen.has(key)) return undefined;
			this.seen.add(key);
			return (file) => contradict(file, session, (fact) => fact.form === form || fact.form.startsWith(`${form} `));
		}
		const broken = this.missing.get(tool);
		const repairs = broken && broken.form !== form ? broken : undefined;
		const { command } = observation;
		const seenKey = `${key} for ${repairs?.form} as ${command}`;
		if (this.seen.has(seenKey)) return undefined;
		this.seen.add(seenKey);
		return (file) => {
			if (repairs) {
				confirm(
					file,
					`repair ${repairs.form}`,
					{ kind: "repair", form, broken: repairs.form, error: repairs.error },
					session,
				);
			}
			if (command) confirm(file, `command ${command}`, { kind: "command", form: command }, session);
			return contradict(file, session, (fact) => fact.broken === form);
		};
	}
}

function confirm(
	file: FactFile,
	key: string,
	seen: Pick<Fact, "kind" | "form" | "broken" | "error">,
	session: string,
): void {
	if (file.forgotten.includes(key)) return;
	const known = file.facts[key];
	// Another way to start the program repairs it now: its confirmations start again.
	if (!known || (known.form !== seen.form && !isConfirmed(known))) {
		file.facts[key] = { ...seen, confirmedBy: [session], contradictedBy: [], saved: false };
		dropOldCandidates(file);
		return;
	}
	if (known.form !== seen.form) return;
	known.contradictedBy = [];
	if (!isConfirmed(known) && !known.confirmedBy.includes(session)) known.confirmedBy.push(session);
}

/** Counts a session against the matching facts and returns the dropped ones that the brain still has. */
function contradict(file: FactFile, session: string, matches: (fact: Fact) => boolean): Fact[] {
	const dropped: Fact[] = [];
	for (const [key, fact] of Object.entries(file.facts)) {
		if (!matches(fact)) continue;
		if (!fact.contradictedBy.includes(session)) fact.contradictedBy.push(session);
		if (isConfirmed(fact) && fact.contradictedBy.length < CONTRADICTIONS) continue;
		delete file.facts[key];
		if (fact.saved) dropped.push(fact);
	}
	return dropped;
}

function dropOldCandidates(file: FactFile): void {
	const candidates = Object.entries(file.facts).filter(([, fact]) => !isConfirmed(fact));
	for (const [key] of candidates.slice(0, Math.max(0, candidates.length - MAX_CANDIDATES))) delete file.facts[key];
}

/** The fact in one sentence. */
export function describe(fact: Fact): string {
	if (fact.kind === "command") return `\`${fact.form}\` works here.`;
	return `\`${fact.broken}\` fails here (${fact.error}); \`${fact.form}\` works.`;
}

/** The prompt section with the confirmed facts, or undefined without any. */
export function formatSection(file: FactFile): string | undefined {
	const confirmed = Object.values(file.facts).filter(isConfirmed);
	const lines = confirmed
		.filter((fact) => fact.kind === "repair")
		.slice(0, MAX_REPAIRS)
		.map((fact) => `- ${describe(fact)}`);
	const commands = confirmed.filter((fact) => fact.kind === "command").slice(0, MAX_COMMANDS);
	if (commands.length > 0) {
		const list = commands.map((fact) => `\`${fact.form}\``).join(", ");
		// Models shorten a command they are only told about, and `python -m unittest` alone can run no tests.
		lines.push(`- These commands work here. Run them exactly as written, with every argument: ${list}.`);
	}
	return lines.length > 0 ? ["Learned from earlier sessions in this repository:", ...lines].join("\n") : undefined;
}
