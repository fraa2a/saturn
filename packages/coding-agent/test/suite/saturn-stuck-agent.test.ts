import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/compat";
import { Type } from "typebox";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExtensionAPI } from "../../src/core/extensions/types.ts";
import stuckAgentExtension from "../../src/extensions/stuck-agent/index.ts";
import { findWorkerWorktree, restoreSnapshot, takeSnapshot } from "../../src/extensions/stuck-agent/worktree.ts";
import { createHarness, type Harness } from "./harness.ts";

const harnesses: Harness[] = [];
afterEach(() => {
	for (const harness of harnesses.splice(0)) harness.cleanup();
});

/** A tool that fails with `error 1 of 9`, `error 2 of 9`... or with the text it is given. */
const registerCheck = (pi: ExtensionAPI) => {
	let calls = 0;
	pi.registerTool({
		name: "check",
		label: "check",
		description: "Checks",
		parameters: Type.Object({ says: Type.Optional(Type.String()) }),
		execute: async (_id, { says }) => {
			throw new Error(says ?? `expected 4 to be 5, error ${++calls} of 9`);
		},
	});
};

const check = (args = {}) => fauxAssistantMessage(fauxToolCall("check", args), { stopReason: "toolUse" });

async function runPrompt(...responses: ReturnType<typeof fauxAssistantMessage>[]) {
	const harness = await createHarness({ extensionFactories: [registerCheck, stuckAgentExtension] });
	harnesses.push(harness);
	const requests: string[] = [];
	harness.setResponses(
		responses.map((response) => (context) => {
			requests.push(JSON.stringify(context.messages.filter((message) => message.role !== "system")));
			return response;
		}),
	);
	await harness.session.prompt("make the check pass");
	return { harness, last: requests.at(-1)! };
}

describe("an agent that repeats an error", () => {
	it("goes back to before it with a note, once per prompt", async () => {
		const { harness, last } = await runPrompt(
			check({ says: "something else entirely" }),
			check(),
			check(),
			check(),
			fauxAssistantMessage("done"),
		);
		expect(last).toContain("something else entirely");
		expect(last.match(/expected 4 to be 5/g)).toHaveLength(1);
		expect(last).toContain("The same error came back 3 times");
		expect(last).toContain("still in the files");
		// The session file keeps everything.
		const entries = harness.sessionManager.getBranch();
		expect(entries.filter((entry) => entry.type === "message" && entry.message.role === "toolResult")).toHaveLength(
			4,
		);
	});

	it("is left alone after the first time", async () => {
		const { last } = await runPrompt(...Array.from({ length: 7 }, () => check()), fauxAssistantMessage("done"));
		expect(last.match(/The same error came back/g)).toHaveLength(1);
		expect(last.match(/"toolResult"/g)).toHaveLength(4);
	});

	it("is not stuck while the errors change", async () => {
		const errors = ["first problem here", "second problem here", "third problem here"];
		const { last } = await runPrompt(...errors.map((says) => check({ says })), fauxAssistantMessage("done"));
		expect(last).not.toContain("came back");
	});
});

describe("a worker's files", () => {
	let dir: string;
	const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" });
	const commit = () => git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qam", "work");

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "saturn-worker-"));
		git("init", "-q");
		git("config", "core.autocrlf", "false");
		writeFileSync(join(dir, ".gitignore"), "ignored.txt\n");
		writeFileSync(join(dir, "a.txt"), "one\n");
		writeFileSync(join(dir, "b.txt"), "b\n");
		git("add", "-A");
		commit();
	});
	afterEach(() => rmSync(dir, { recursive: true, force: true }));

	it("come back as they were, uncommitted work included", async () => {
		writeFileSync(join(dir, "a.txt"), "two\n");
		writeFileSync(join(dir, "draft.txt"), "draft\n");
		git("add", "a.txt");
		const status = git("status", "--porcelain");
		const snapshot = await takeSnapshot(dir);
		writeFileSync(join(dir, "a.txt"), "three\n");
		writeFileSync(join(dir, "new.txt"), "new\n");
		writeFileSync(join(dir, "ignored.txt"), "kept\n");
		rmSync(join(dir, "b.txt"));
		rmSync(join(dir, "draft.txt"));

		expect(await restoreSnapshot(dir, snapshot)).toBe(true);
		expect(readFileSync(join(dir, "a.txt"), "utf8").trim()).toBe("two");
		expect(readFileSync(join(dir, "draft.txt"), "utf8").trim()).toBe("draft");
		expect(existsSync(join(dir, "b.txt"))).toBe(true);
		expect(existsSync(join(dir, "new.txt"))).toBe(false);
		expect(existsSync(join(dir, "ignored.txt"))).toBe(true);
		expect(git("status", "--porcelain")).toBe(status);
	});

	it("stay when the worker committed", async () => {
		const snapshot = await takeSnapshot(dir);
		writeFileSync(join(dir, "a.txt"), "two\n");
		commit();
		expect(await restoreSnapshot(dir, snapshot)).toBe(false);
		expect(readFileSync(join(dir, "a.txt"), "utf8")).toBe("two\n");
	});

	it("are only touched inside a worker's worktree", () => {
		const worker = { AGENTMESH_ROLE: "worker", AGENTMESH_WORKTREE: dir };
		expect(findWorkerWorktree(join(dir, "src"), worker)).toBe(dir);
		expect(findWorkerWorktree(tmpdir(), worker)).toBeUndefined();
		expect(findWorkerWorktree(dir, { ...worker, AGENTMESH_ROLE: "reviewer" })).toBeUndefined();
		expect(findWorkerWorktree(dir, {})).toBeUndefined();
	});

	it("go back together with the conversation", async () => {
		const harness = await createHarness({
			extensionFactories: [
				registerCheck,
				(pi) => pi.on("tool_call", () => writeFileSync(join(harness.tempDir, "a.txt"), "attempt\n")),
				stuckAgentExtension,
			],
		});
		harnesses.push(harness);
		execFileSync("git", ["clone", "-q", dir, harness.tempDir]);
		vi.stubEnv("AGENTMESH_ROLE", "worker");
		vi.stubEnv("AGENTMESH_WORKTREE", harness.tempDir);
		harness.setResponses([check(), check(), check(), fauxAssistantMessage("done")]);
		await harness.session.prompt("make the check pass");
		expect(JSON.stringify(harness.session.messages)).toContain("The files are back");
		expect(readFileSync(join(harness.tempDir, "a.txt"), "utf8").trim()).toBe("one");
	});
});
