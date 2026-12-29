import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import { observeSaturnShellCommand } from "./sessionExperience.ts";
import {
  formatRecoveryNote,
  StuckAgentDetector,
  type StuckState,
  type ToolCallRecord,
  type ToolFailureInput,
} from "./stuckAgent.ts";
import type { RepositoryStoreOptions } from "./repositoryStore.ts";

const MAX_TRACKED_THREADS = 256;
const MAX_SEEN_ITEMS = 4096;

export interface UniversalTurnItemObservation {
  readonly driver: string;
  readonly threadId: string;
  readonly cwd: string | null | undefined;
  readonly turnItem: OrchestrationV2TurnItem;
}

export interface UniversalStuckDetection {
  readonly driver: string;
  readonly threadId: string;
  readonly stuck: StuckState;
  readonly recoveryNote: string;
}

function isSettledItemStatus(status: string): boolean {
  return status === "completed" || status === "failed" || status === "cancelled";
}

function stringifyToolOutput(output: unknown): string {
  if (typeof output === "string") return output;
  if (output === null || output === undefined) return "";
  if (typeof output === "object") {
    const obj = output as Record<string, unknown>;
    if (typeof obj.error === "string") return obj.error;
    if (typeof obj.message === "string") return obj.message;
    if (typeof obj.output === "string") return obj.output;
    if (Array.isArray(obj.content)) {
      const texts = obj.content
        .map((block) =>
          typeof block === "object" &&
          block !== null &&
          typeof (block as Record<string, unknown>).text === "string"
            ? ((block as Record<string, unknown>).text as string)
            : "",
        )
        .filter(Boolean);
      if (texts.length > 0) return texts.join("\n");
    }
    try {
      return JSON.stringify(output);
    } catch {
      return String(output);
    }
  }
  return String(output);
}

function isDynamicToolFailure(
  turnItem: Extract<OrchestrationV2TurnItem, { type: "dynamic_tool" }>,
): boolean {
  if (turnItem.status === "failed") return true;
  if (typeof turnItem.output === "object" && turnItem.output !== null) {
    const obj = turnItem.output as Record<string, unknown>;
    if (obj.isError === true || obj.ok === false) return true;
  }
  return false;
}

/**
 * Provider-agnostic monitor that observes settled turn items from every adapter:
 * 1. Feeds completed/failed shell commands into repository-fact learning and brain map refreshes.
 * 2. Feeds tool failures into StuckAgentDetector and returns a recovery notice after 3 identical repeats.
 */
export class UniversalTurnMonitor {
  private readonly detectors = new Map<string, StuckAgentDetector>();
  private readonly seenShellItems = new Set<string>();
  private readonly seenFailureItems = new Set<string>();
  private readonly options: {
    readonly storeOptions?: RepositoryStoreOptions;
    readonly syncBrain?: boolean;
  };

  constructor(options?: {
    readonly storeOptions?: RepositoryStoreOptions;
    readonly syncBrain?: boolean;
  }) {
    this.options = options ?? {};
  }

  observeTurnItem(input: UniversalTurnItemObservation): UniversalStuckDetection | undefined {
    const { driver, threadId, cwd, turnItem } = input;
    if (!isSettledItemStatus(turnItem.status)) {
      return undefined;
    }

    if (turnItem.type === "command_execution") {
      if (!this.seenShellItems.has(turnItem.id)) {
        this.remember(this.seenShellItems, turnItem.id);
        const exitCode =
          turnItem.exitCode ??
          (turnItem.status === "failed" || turnItem.outputIndicatesFailure ? 1 : 0);
        void observeSaturnShellCommand({
          sessionId: threadId,
          cwd,
          command: turnItem.input,
          output: turnItem.output ?? "",
          exitCode,
          ...(this.options.storeOptions ? { storeOptions: this.options.storeOptions } : {}),
          ...(this.options.syncBrain !== undefined ? { syncBrain: this.options.syncBrain } : {}),
        }).catch(() => {});
      }

      const failed =
        turnItem.status === "failed" ||
        turnItem.outputIndicatesFailure === true ||
        (turnItem.exitCode !== undefined && turnItem.exitCode !== 0);

      if (!failed || this.seenFailureItems.has(turnItem.id)) {
        return undefined;
      }
      this.remember(this.seenFailureItems, turnItem.id);

      return this.recordFailure({
        driver,
        threadId,
        turnId: String(turnItem.providerTurnId ?? turnItem.runId ?? turnItem.id),
        toolCalls: [{ name: "command_execution", arguments: { command: turnItem.input } }],
        results: [
          {
            toolName: "command_execution",
            output: turnItem.output ?? "",
            isError: true,
          },
        ],
      });
    }

    if (turnItem.type === "dynamic_tool") {
      if (!isDynamicToolFailure(turnItem) || this.seenFailureItems.has(turnItem.id)) {
        return undefined;
      }
      this.remember(this.seenFailureItems, turnItem.id);

      const toolName = turnItem.toolName ?? "dynamic_tool";
      const args =
        typeof turnItem.input === "object" &&
        turnItem.input !== null &&
        !Array.isArray(turnItem.input)
          ? (turnItem.input as Record<string, unknown>)
          : { input: turnItem.input };
      return this.recordFailure({
        driver,
        threadId,
        turnId: String(turnItem.providerTurnId ?? turnItem.runId ?? turnItem.id),
        toolCalls: [{ name: toolName, arguments: args }],
        results: [
          {
            toolName,
            output: stringifyToolOutput(turnItem.output),
            isError: true,
          },
        ],
      });
    }

    return undefined;
  }

  clearThread(threadId: string): void {
    this.detectors.delete(threadId);
  }

  private recordFailure(input: {
    readonly driver: string;
    readonly threadId: string;
    readonly turnId: string;
    readonly toolCalls: ReadonlyArray<ToolCallRecord>;
    readonly results: ReadonlyArray<ToolFailureInput>;
  }): UniversalStuckDetection | undefined {
    let detector = this.detectors.get(input.threadId);
    if (!detector) {
      detector = new StuckAgentDetector();
      this.detectors.set(input.threadId, detector);
      if (this.detectors.size > MAX_TRACKED_THREADS) {
        const oldest = this.detectors.keys().next().value;
        if (oldest !== undefined) this.detectors.delete(oldest);
      }
    }

    const stuck = detector.recordTurn({
      turnId: input.turnId,
      toolCalls: input.toolCalls,
      results: input.results,
    });
    if (!stuck) return undefined;

    // Reset after firing so the next recovery notice requires 3 fresh repeats.
    detector.reset();
    return {
      driver: input.driver,
      threadId: input.threadId,
      stuck,
      recoveryNote: formatRecoveryNote(stuck, false),
    };
  }

  private remember(set: Set<string>, id: string): void {
    set.add(id);
    if (set.size > MAX_SEEN_ITEMS) {
      const oldest = set.values().next().value;
      if (oldest !== undefined) set.delete(oldest);
    }
  }
}
