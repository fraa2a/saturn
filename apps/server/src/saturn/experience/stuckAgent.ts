import { stripAnsi } from "../outputFilters/ansi.ts";

export const REPEATS = 3;
const MIN_FAILURE_LENGTH = 12;
const MAX_ERROR_LENGTH = 1500;
const MAX_ATTEMPTS_LENGTH = 2500;
const MAX_ATTEMPT_LENGTH = 300;

export interface ToolFailureInput {
  readonly toolName: string;
  readonly output: string;
  readonly isError: boolean;
}

export interface ToolCallRecord {
  readonly name: string;
  readonly arguments: Record<string, unknown>;
}

interface Failure {
  readonly signature: string;
  readonly tool: string;
  readonly text: string;
}

interface TurnRecord {
  readonly turnId: string;
  readonly attempts: Array<string>;
  readonly failures: Array<Failure>;
}

export interface StuckState {
  readonly turnIds: Array<string>;
  readonly tool: string;
  readonly error: string;
  readonly attempts: Array<string>;
}

/** Tracks repeated identical tool failures across turns and flags when an agent is stuck. */
export class StuckAgentDetector {
  private readonly turns: Array<TurnRecord> = [];

  recordTurn(input: {
    readonly turnId: string;
    readonly toolCalls: ReadonlyArray<ToolCallRecord>;
    readonly results: ReadonlyArray<ToolFailureInput>;
  }): StuckState | undefined {
    const failures = input.results.flatMap((result) => readFailure(result) ?? []);
    const attempts = input.toolCalls.map((call) => describeCall(call.name, call.arguments));
    this.turns.push({ turnId: input.turnId, attempts, failures });

    for (const failure of failures) {
      const isSame = (turn: TurnRecord) =>
        turn.failures.some(({ signature }) => signature === failure.signature);
      if (this.turns.filter(isSame).length < REPEATS) continue;
      const first = this.turns.findIndex(isSame);
      const dropped = this.turns.slice(first);
      return {
        turnIds: dropped.map((turn) => turn.turnId),
        tool: failure.tool,
        error: failure.text,
        attempts: dropped.flatMap((turn) => turn.attempts),
      };
    }
    return undefined;
  }

  reset(): void {
    this.turns.length = 0;
  }
}

export function normalizeFailureSignature(toolName: string, rawOutput: string): string | undefined {
  const failure = readFailure({ toolName, output: rawOutput, isError: true });
  return failure?.signature;
}

function readFailure(result: ToolFailureInput): Failure | undefined {
  if (!result.isError) return undefined;
  const text = stripAnsi(result.output)
    .replace(/\n*Command exited with code \d+\s*$/, "")
    .trim();
  if (text.length < MIN_FAILURE_LENGTH) return undefined;
  const plain = text
    .replace(/0x[\da-f]+|\b[\da-f]{7,}\b|\d+([.,]\d+)*/gi, "#")
    .replace(/\s+/g, " ")
    .toLowerCase();
  return { signature: `${result.toolName} ${plain}`, tool: result.toolName, text };
}

function describeCall(name: string, args: Record<string, unknown>): string {
  const values = Object.values(args).map((value) =>
    typeof value === "string" ? value : JSON.stringify(value),
  );
  return `${name}: ${cut(values.join(" | ").replace(/\s+/g, " "), MAX_ATTEMPT_LENGTH)}`;
}

function cut(text: string, length: number): string {
  return text.length <= length ? text : `${text.slice(0, length)}...`;
}

export function formatRecoveryNote(stuck: StuckState, filesRestored = false): string {
  const { error, attempts } = stuck;
  const shownError =
    error.length <= MAX_ERROR_LENGTH ? error : `...${error.slice(-MAX_ERROR_LENGTH)}`;
  const lines: Array<string> = [];
  let length = 0;
  for (const attempt of [...new Set(attempts)]) {
    length += attempt.length;
    if (length > MAX_ATTEMPTS_LENGTH) break;
    lines.push(`- ${attempt}`);
  }
  const files = filesRestored
    ? "The files are back as they were before these attempts."
    : "The changes of these attempts are still in the files: look at them before you go on, and undo what did not help.";
  return `The same error came back ${REPEATS} times. Stop repeating the same sequence and take a different approach.

The error, from ${stuck.tool}:
${shownError}

What was tried without success:
${lines.join("\n")}

${files} Do not repeat these attempts. Find out why they failed, then take a different approach.`;
}
