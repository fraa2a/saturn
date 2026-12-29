import type { Observation } from "./observe.ts";

export const CONFIRMATIONS = 3;
export const CONTRADICTIONS = 2;
const MAX_REPAIRS = 4;
const MAX_COMMANDS = 5;
const MAX_CANDIDATES = 40;

export interface Fact {
  kind: "repair" | "command";
  form: string;
  broken?: string;
  error?: string;
  confirmedBy: Array<string>;
  contradictedBy: Array<string>;
  saved: boolean;
}

export interface FactFile {
  facts: Record<string, Fact>;
  forgotten: Array<string>;
}

export function emptyFacts(): FactFile {
  return { facts: {}, forgotten: [] };
}

export function isConfirmed(fact: Fact): boolean {
  return fact.confirmedBy.length >= CONFIRMATIONS;
}

export function isUnsavedFact(fact: Fact): boolean {
  return isConfirmed(fact) && !fact.saved;
}

export class SessionFacts {
  private readonly missing = new Map<string, { form: string; error: string }>();
  private readonly seen = new Set<string>();

  fold(observation: Observation, session: string): ((file: FactFile) => Array<Fact>) | undefined {
    const { form, tool } = observation;
    const key = `${observation.kind} ${form}`;
    if (observation.kind === "missing") {
      this.missing.set(tool, { form, error: observation.error });
      if (this.seen.has(key)) return undefined;
      this.seen.add(key);
      return (file) =>
        contradict(file, session, (fact) => fact.form === form || fact.form.startsWith(`${form} `));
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
      if (command) {
        confirm(file, `command ${command}`, { kind: "command", form: command }, session);
      }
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
  if (!known || (known.form !== seen.form && !isConfirmed(known))) {
    file.facts[key] = { ...seen, confirmedBy: [session], contradictedBy: [], saved: false };
    dropOldCandidates(file);
    return;
  }
  if (known.form !== seen.form) return;
  known.contradictedBy = [];
  if (!isConfirmed(known) && !known.confirmedBy.includes(session)) {
    known.confirmedBy.push(session);
  }
}

function contradict(
  file: FactFile,
  session: string,
  matches: (fact: Fact) => boolean,
): Array<Fact> {
  const dropped: Array<Fact> = [];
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
  for (const [key] of candidates.slice(0, Math.max(0, candidates.length - MAX_CANDIDATES))) {
    delete file.facts[key];
  }
}

export function describeFact(fact: Fact): string {
  if (fact.kind === "command") return `\`${fact.form}\` works here.`;
  return `\`${fact.broken}\` fails here (${fact.error}); \`${fact.form}\` works.`;
}

export function brainFactTitle(fact: Fact): string {
  return fact.kind === "command"
    ? `Works: ${fact.form}`
    : `Use ${fact.form} instead of ${fact.broken}`;
}

export function formatFactsSection(file: FactFile): string | undefined {
  const confirmed = Object.values(file.facts).filter(isConfirmed);
  const lines = confirmed
    .filter((fact) => fact.kind === "repair")
    .slice(0, MAX_REPAIRS)
    .map((fact) => `- ${describeFact(fact)}`);
  const commands = confirmed.filter((fact) => fact.kind === "command").slice(0, MAX_COMMANDS);
  if (commands.length > 0) {
    const list = commands.map((fact) => `\`${fact.form}\``).join(", ");
    lines.push(
      `- These commands work here. Run them exactly as written, with every argument: ${list}.`,
    );
  }
  return lines.length > 0
    ? ["Learned from earlier sessions in this repository:", ...lines].join("\n")
    : undefined;
}
