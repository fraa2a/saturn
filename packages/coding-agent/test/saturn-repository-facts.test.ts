import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { emptyFacts, type FactFile, formatSection, SessionFacts } from "../src/extensions/repository-facts/facts.ts";
import { observe } from "../src/extensions/repository-facts/observe.ts";
import { RepositoryStore } from "../src/extensions/repository-store.ts";

describe("reading a command", () => {
	it.each([
		["npm run check", "npm run check", "check"],
		["cd packages/ai && npm test", "cd packages/ai && npm test", "test"],
		["python -m pytest -q tests/a.py", "python -m pytest", "pytest"],
		["timeout 60 npx vitest --run", "npx vitest", "vitest"],
		["cargo test --all", "cargo test", "cargo"],
		[".venv/Scripts/pytest.exe -q", ".venv/Scripts/pytest.exe", "pytest"],
	])("%s works", (command, form, tool) => {
		expect(observe(command, "ok", 0)).toMatchObject({ kind: "worked", form, tool });
	});

	// Without its arguments `python -m unittest` finds no tests here and still looks fine.
	it.each([
		["python -m unittest checks.prices -v", "python -m unittest checks.prices"],
		["cd web && npx vitest --run", "cd web && npx vitest --run"],
		["npm test -- --token abc", undefined],
		["pytest /home/me/x", undefined],
		["pytest -k 'a or b'", undefined],
		["ls -la", undefined],
	])("%s is remembered whole or not at all", (command, whole) => {
		const observation = observe(command, "ok", 0);
		expect(observation?.kind === "worked" ? observation.command : "missing").toBe(whole);
	});

	// The exit code is another program's, the form is not the whole story, or it means nothing elsewhere.
	it.each(["npm test | tail -5", "npm test; echo done", "CI=1 npm test", "/opt/x/pytest", "cd /tmp/a && npm test"])(
		"%s proves nothing",
		(command) => expect(observe(command, "ok", 0)).toBeUndefined(),
	);

	it.each([
		["pytest -q", "bash: line 1: pytest: command not found", 127, "command not found"],
		["pytest | tail", "/usr/bin/bash: line 1: pytest: command not found", 0, "command not found"],
		["tsc", "tsc : The term 'tsc' is not recognized as the name of a cmdlet", 1, "command not found"],
		["python3 a.py", "'python3' is not recognized as an internal or external command", 1, "command not found"],
		["python -m pytest", "C:\\Python\\python.exe: No module named pytest\n", 1, "no such module"],
		["npm run lint", 'npm error Missing script: "lint"', 1, "no such script"],
	])("%s does not start", (command, output, code, error) => {
		expect(observe(command, output, code)).toMatchObject({ kind: "missing", error });
	});

	it("does not blame the program for what it printed", () => {
		expect(observe("pytest -q", "ModuleNotFoundError: No module named 'numpy'\n1 error", 2)).toBeUndefined();
	});
});

/** Runs a session's commands, as [command, output, exit code], against the facts. */
function runSession(file: FactFile, id: string, ...commands: [string, string, number][]) {
	const session = new SessionFacts();
	return commands.flatMap(([command, output, code]) => {
		const observation = observe(command, output, code);
		return (observation && session.fold(observation, id)?.(file)) ?? [];
	});
}

const NO_PYTEST: [string, string, number] = ["pytest", "pytest: command not found", 127];
const MODULE: [string, string, number] = ["python -m pytest", "3 passed", 0];

describe("facts", () => {
	it("need three sessions", () => {
		const file = emptyFacts();
		runSession(file, "a", NO_PYTEST, MODULE, MODULE);
		runSession(file, "a", NO_PYTEST, MODULE);
		runSession(file, "b", NO_PYTEST, MODULE);
		expect(formatSection(file)).toBeUndefined();
		runSession(file, "c", NO_PYTEST, MODULE);
		expect(formatSection(file)).toBe(
			"Learned from earlier sessions in this repository:\n- `pytest` fails here (command not found); `python -m pytest` works.\n- These commands work here. Run them exactly as written, with every argument: `python -m pytest`.",
		);
	});

	it("go after two sessions in a row that contradict them", () => {
		const file = emptyFacts();
		for (const id of ["a", "b", "c"]) runSession(file, id, NO_PYTEST, MODULE);
		file.facts["repair pytest"]!.saved = true;
		const works: [string, string, number] = ["pytest", "3 passed", 0];
		runSession(file, "d", works);
		runSession(file, "e", NO_PYTEST, MODULE);
		expect(runSession(file, "f", works)).toEqual([]);
		expect(runSession(file, "g", works)).toMatchObject([{ broken: "pytest" }]);
		expect(file.facts["repair pytest"]).toBeUndefined();
	});

	it("stay forgotten", () => {
		const file: FactFile = { facts: {}, forgotten: ["command npm test"] };
		runSession(file, "a", ["npm test", "ok", 0]);
		expect(file.facts).toEqual({});
	});
});

describe("the store", () => {
	const dir = mkdtempSync(join(tmpdir(), "saturn-store-"));
	afterEach(() => rmSync(dir, { recursive: true, force: true }));

	it("keeps the changes of sessions that write at the same time", async () => {
		vi.stubEnv("PI_CODING_AGENT_DIR", dir);
		const stores = Array.from({ length: 6 }, () => new RepositoryStore<string[]>("t", "/x/.git", () => []));
		await Promise.all(stores.map((store, i) => store.update((data) => void data.push(`${i}`))));
		expect((await stores[0]!.read()).sort()).toEqual(["0", "1", "2", "3", "4", "5"]);
	});
});
