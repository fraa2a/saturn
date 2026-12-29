import * as NodeAssert from "node:assert/strict";
import { describe, it } from "vite-plus/test";
import {
  detectRunCommand,
  detectRunId,
  formatWakeNotice,
  RunWatcher,
  summarizeBackgroundWorkers,
  type AgentMeshFeedSnapshot,
  type EndedAgent,
} from "./AgentMeshTracker.ts";

describe("AgentMeshTracker", () => {
  it("detects run start/end commands and extracts run ids", () => {
    NodeAssert.equal(detectRunCommand("agentmesh run start 'Build feature'"), "start");
    NodeAssert.equal(detectRunCommand("agentmesh run end t-abc123 --status done"), "end");
    NodeAssert.equal(detectRunCommand("agentmesh run list"), "none");
    NodeAssert.equal(
      detectRunId("agentmesh run start 'Build'", "run t-abc123 in saturn\n"),
      "t-abc123",
    );
    NodeAssert.equal(detectRunId("agentmesh run attach t-xyz999", ""), "t-xyz999");
  });

  it("summarizes active workers and picks the busiest running agent with activity", () => {
    const summary = summarizeBackgroundWorkers([
      {
        id: "s-1",
        run: "t-1",
        title: "Idle Worker",
        role: "worker",
        status: "idle",
        updatedAt: 100,
        endedAt: 100,
        activity: null,
      },
      {
        id: "s-2",
        run: "t-1",
        title: "Waiting Worker",
        role: "worker",
        status: "waiting",
        updatedAt: 200,
        endedAt: null,
        activity: "waiting on review",
      },
      {
        id: "s-3",
        run: "t-1",
        title: "Backend Worker",
        role: "worker",
        status: "running",
        updatedAt: 300,
        endedAt: null,
        activity: "running vitest",
      },
    ]);
    NodeAssert.equal(summary.activeCount, 2);
    NodeAssert.equal(summary.runningCount, 1);
    NodeAssert.equal(summary.waitingCount, 1);
    NodeAssert.equal(summary.busiest?.id, "s-3");
    NodeAssert.ok(summary.summaryLine?.includes("2 agents working"));
    NodeAssert.ok(summary.summaryLine?.includes("Backend Worker: running vitest"));
  });

  it("emits deduplicated turn-end wake notices and ignores pre-existing ended agents", () => {
    const batches: Array<ReadonlyArray<EndedAgent>> = [];
    const watcher = new RunWatcher((ended) => batches.push(ended), { coalesceMs: 0 });

    const baseline: AgentMeshFeedSnapshot = {
      version: 1,
      runs: [{ id: "t-1", title: "Demo", project: "saturn", status: "running", orchestrator: null }],
      agents: [
        {
          id: "s-old",
          run: "t-1",
          title: "Old",
          role: "worker",
          status: "idle",
          updatedAt: 10,
          endedAt: 10,
          activity: null,
        },
        {
          id: "s-work",
          run: "t-1",
          title: "Worker",
          role: "worker",
          status: "running",
          updatedAt: 20,
          endedAt: null,
          activity: "coding",
        },
      ],
    };

    watcher.start(baseline, "t-1");
    watcher.observe(baseline);
    NodeAssert.equal(batches.length, 0);

    const finished: AgentMeshFeedSnapshot = {
      version: 2,
      runs: baseline.runs,
      agents: [
        baseline.agents[0]!,
        { ...baseline.agents[1]!, status: "idle", endedAt: 30, updatedAt: 30 },
      ],
    };
    watcher.observe(finished);
    NodeAssert.equal(batches.length, 1);
    NodeAssert.equal(batches[0]![0]!.id, "s-work");

    // Observing the same ended snapshot again does not duplicate the notice.
    watcher.observe(finished);
    NodeAssert.equal(batches.length, 1);

    const notice = formatWakeNotice(batches[0]!);
    NodeAssert.ok(notice.includes("Worker (s-work)"));
    NodeAssert.ok(notice.includes("agentmesh agent result s-work"));
  });
});
