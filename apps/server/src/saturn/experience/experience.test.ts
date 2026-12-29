// oxlint-disable effecttsgo/node-builtin-import -- plain async code that runs outside the Effect runtime.
import * as NodeAssert from "node:assert/strict";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import { describe, it } from "vite-plus/test";
import {
  CONFIRMATIONS,
  emptyFacts,
  formatFactsSection,
  formatRecoveryNote,
  isConfirmed,
  isGitCommitCommand,
  observe,
  REPEATS,
  RepositoryStore,
  SessionFacts,
  StuckAgentDetector,
  UniversalTurnMonitor,
} from "./index.ts";

describe("saturn experience", () => {
  it("confirms repository commands and repairs across 3 sessions and drops after 2 contradictions", () => {
    const file = emptyFacts();

    for (let i = 1; i <= CONFIRMATIONS; i++) {
      const session = new SessionFacts();
      const missing = observe("pytest", "pytest: command not found", 127);
      NodeAssert.equal(missing?.kind, "missing");
      const changeMissing = missing && session.fold(missing, `s${i}`);
      if (changeMissing) changeMissing(file);

      const worked = observe("python3 -m pytest -k smoke", "3 passed", 0);
      NodeAssert.equal(worked?.kind, "worked");
      const changeWorked = worked && session.fold(worked, `s${i}`);
      if (changeWorked) changeWorked(file);
    }

    const confirmed = Object.values(file.facts).filter(isConfirmed);
    NodeAssert.equal(confirmed.length, 2);

    const section = formatFactsSection(file);
    NodeAssert.ok(section);
    NodeAssert.ok(
      section.includes("`pytest` fails here (command not found); `python3 -m pytest` works."),
    );
    NodeAssert.ok(section.includes("`python3 -m pytest -k smoke`"));

    // Two contradicting sessions drop the confirmed facts.
    for (let i = 1; i <= 2; i++) {
      const session = new SessionFacts();
      const missingAgain = observe("python3 -m pytest", "No module named pytest", 1);
      const change = missingAgain && session.fold(missingAgain, `contra-${i}`);
      if (change) change(file);
    }
    NodeAssert.equal(Object.values(file.facts).filter(isConfirmed).length, 0);
  });

  it("persists facts in RepositoryStore with locking", async () => {
    const tempDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "saturn-repo-store-"));
    try {
      const store = new RepositoryStore("facts", "/repo/demo/.git", emptyFacts, {
        baseDir: tempDir,
      });
      await store.update((data) => {
        data.forgotten.push("command npm test");
      });
      const loaded = await store.read();
      NodeAssert.deepEqual(loaded.forgotten, ["command npm test"]);
    } finally {
      await NodeFSP.rm(tempDir, { recursive: true, force: true });
    }
  });

  it("detects git commit commands including git -C forms", () => {
    NodeAssert.equal(isGitCommitCommand("git commit -m 'feat: init'"), true);
    NodeAssert.equal(isGitCommitCommand("git -C packages/app commit --amend"), true);
    NodeAssert.equal(isGitCommitCommand("git status"), false);
  });

  it("detects 3 identical failures ignoring numbers and hashes and formats a recovery note", () => {
    const detector = new StuckAgentDetector();
    for (let i = 1; i < REPEATS; i++) {
      const stuck = detector.recordTurn({
        turnId: `t${i}`,
        toolCalls: [{ name: "Bash", arguments: { command: `npm test --seed=${i}` } }],
        results: [
          {
            toolName: "Bash",
            isError: true,
            output: `Error: ECONNREFUSED at 0xdeadbeef${i} after ${i * 100}ms\nCommand exited with code 1`,
          },
        ],
      });
      NodeAssert.equal(stuck, undefined);
    }

    const stuck = detector.recordTurn({
      turnId: "t3",
      toolCalls: [{ name: "Bash", arguments: { command: "npm test --seed=3" } }],
      results: [
        {
          toolName: "Bash",
          isError: true,
          output: "Error: ECONNREFUSED at 0x1234abcd after 350ms\nCommand exited with code 1",
        },
      ],
    });
    NodeAssert.ok(stuck);
    NodeAssert.deepEqual(stuck.turnIds, ["t1", "t2", "t3"]);
    const note = formatRecoveryNote(stuck, false);
    NodeAssert.ok(note.includes("The same error came back 3 times"));
    NodeAssert.ok(note.includes("Do not repeat these attempts."));
  });

  it("fires UniversalTurnMonitor stuck-agent recovery across all providers (antigravity, opencode, codex, claudeAgent)", () => {
    const monitor = new UniversalTurnMonitor({ syncBrain: false });
    const drivers = ["antigravity", "opencode", "codex", "claudeAgent"] as const;

    for (const driver of drivers) {
      const threadId = `thread-${driver}`;
      for (let i = 1; i < REPEATS; i++) {
        const item = {
          id: `${driver}-item-${i}`,
          threadId,
          runId: `${driver}-run-${i}`,
          providerTurnId: `${driver}-turn-${i}`,
          type: "command_execution",
          status: "failed",
          input: `npm test --seed=${i}`,
          output: `Error: ECONNREFUSED at 0xdeadbeef${i} after ${i * 100}ms`,
          exitCode: 1,
        } as unknown as OrchestrationV2TurnItem;
        const result = monitor.observeTurnItem({
          driver,
          threadId,
          cwd: undefined,
          turnItem: item,
        });
        NodeAssert.equal(result, undefined);
      }

      const thirdItem = {
        id: `${driver}-item-3`,
        threadId,
        runId: `${driver}-run-3`,
        providerTurnId: `${driver}-turn-3`,
        type: "command_execution",
        status: "failed",
        input: "npm test --seed=3",
        output: "Error: ECONNREFUSED at 0x1234abcd after 350ms",
        exitCode: 1,
      } as unknown as OrchestrationV2TurnItem;
      const detected = monitor.observeTurnItem({
        driver,
        threadId,
        cwd: undefined,
        turnItem: thirdItem,
      });
      NodeAssert.ok(detected, `expected stuck detection for driver ${driver}`);
      NodeAssert.equal(detected.driver, driver);
      NodeAssert.equal(detected.threadId, threadId);
      NodeAssert.ok(detected.recoveryNote.includes("The same error came back 3 times"));
    }
  });
});
