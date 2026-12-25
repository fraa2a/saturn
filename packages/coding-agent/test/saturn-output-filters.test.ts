import { readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { createEventBus } from "../src/core/event-bus.ts";
import type { ExtensionAPI, ToolResultEvent, ToolResultEventResult } from "../src/core/extensions/types.ts";
import { findProgram, findScriptProgram } from "../src/extensions/output-filters/command.ts";
import { filterOutput } from "../src/extensions/output-filters/filter.ts";
import outputFiltersExtension from "../src/extensions/output-filters/index.ts";
import { shortenLog } from "../src/extensions/output-filters/log.ts";

const many = (count: number, line: (i: number) => string) =>
	Array.from({ length: count }, (_, i) => line(i)).join("\n");
const FETCHES = many(80, (i) => `npm http fetch GET 200 https://registry.example/p-${i} 40ms (cache miss)`);

describe("finding the program", () => {
	it.each([
		["npm ci", "npm"],
		["cd app && FOO=1 npx tsc --noEmit 2>&1 | tail -20", "tsc"],
		["timeout 60 cargo test > out.txt", "cargo"],
		["python -m pytest -v", "pytest"],
		['node "C:/x/node_modules/vitest/dist/cli.js" --run', "vitest"],
		["git grep -n foo", "grep"],
		["npm ci; npm test", "npm"],
		["npm test | rg FAIL", "rg"],
		["ls -lh src; rg -n foo src", "rg"],
	])("%s", (command, name) => expect(findProgram(command)?.name).toBe(name));

	// Output of two programs, or syntax the reader does not follow.
	it.each(["git show && npm ci", "npm ci & npm test", "echo $(npm ci)", "(npm ci)", 'npm run "a', "npm ci <<E"])(
		"gives up on %s",
		(command) => expect(findProgram(command)).toBeUndefined(),
	);

	it("reads the script npm runs", () => {
		expect(findScriptProgram("\n> shop@1.0.0 test\n> vitest --run\n\nRUN")?.name).toBe("vitest");
		expect(findScriptProgram("quoted\n> text\n> vitest\n")).toBeUndefined();
	});
});

describe("filtering", () => {
	it("drops downloads and keeps failed ones, warnings and the summary", () => {
		const problems = "npm http fetch GET 404 https://registry.example/x 9ms\nnpm warn deprecated a@1.0.0: use b";
		const result = filterOutput("npm ci", `${FETCHES}\n${problems}\nadded 80 packages in 9s\n`);
		expect(result).toEqual({
			kind: "lines",
			text: `${problems}\nadded 80 packages in 9s\n`,
			removed: ["download lines (80)"],
			showsProblems: true,
		});
	});

	it("keeps the last state of a progress bar and any state with a problem", () => {
		const states = many(200, (i) => `\r\x1b[36m\u280b\x1b[0m step ${i}`).replaceAll("\n", "");
		const result = filterOutput("npm ci", `${states}\rnpm error network\r\u2819 step 201\rdone\r\n`);
		expect(result?.text).toBe("npm error network\ndone\n");
	});

	it("drops fast passing tests and keeps slow and failing ones", () => {
		const fast = many(80, (i) => ` \u2713 a.test.js > adds number ${i} 2ms`);
		const rest = " \u2713 a.test.js > loads 340ms\n \u00d7 a.test.js > saves 3ms\nTests  1 failed | 81 passed";
		const header = "\n> shop@1.0.0 test\n> vitest --run\n\n";
		expect(filterOutput("npm test", `${header}${fast}\n${rest}`)?.text).toBe(header + rest);
	});

	it("cuts long lines of a search", () => {
		const result = filterOutput("rg foo", `a.js:1:foo\nb.js:1:${"x".repeat(9000)}`);
		expect(result?.text).toMatch(/^a\.js:1:foo\nb\.js:1:x+ \[\+8007 characters\]$/);
	});

	it("folds repeated lines", () => {
		const result = filterOutput("vite build", `start\n${many(90, () => "waiting for the other build to end")}\nend`);
		expect(result?.text).toBe("start\nwaiting for the other build to end [90 times]\nend");
	});

	it.each([
		["an unknown program", "./deploy.sh", FETCHES],
		["a diff", "git diff", many(200, () => "+ same line")],
		["short output", "npm ci", FETCHES.slice(0, 900)],
	])("leaves %s unchanged", (_name, command, output) => expect(filterOutput(command, output)).toBeUndefined());
});

describe("logs", () => {
	it("counts routine lines and keeps rare, slow and failing ones", () => {
		const routine = (i: number) => `08:00:${10 + (i % 50)} info GET /orders/${1000 + i} 200 ${10 + (i % 80)}ms`;
		const special = [
			"08:01:00 info config reloaded: pool 20 -> 2",
			"08:01:00 info GET /orders/1234 200 45210ms",
			"08:01:00 info GET /orders/1234 500 12ms",
			"08:01:00 warn request waited",
			"    at Pool.acquire (pool.js:12:3)",
		];
		const lines = Array.from({ length: 100 }, (_, i) => routine(i));
		const trouble = Array.from({ length: 20 }, () => special).flat();
		expect(shortenLog([...lines, ...special, ...lines].join("\n"))).toEqual({
			text: [...lines.slice(0, 3), "[lines 4-100: routine]", ...special, "[lines 106-205: routine]"].join("\n"),
			leftOut: 197,
		});
		// However often they come, failures stay.
		const failures = trouble.filter((line) => /500|warn|at Pool/.test(line));
		expect(shortenLog(failures.join("\n"))).toBeUndefined();
	});
});

describe("tool results", () => {
	type Handler = (event: ToolResultEvent) => Promise<ToolResultEventResult | undefined>;
	function loadHandler(): Handler {
		let handler: Handler | undefined;
		const pi = {
			on: (_name: string, on: Handler) => {
				handler = on;
			},
			events: createEventBus(),
		};
		outputFiltersExtension(pi as unknown as ExtensionAPI);
		return handler!;
	}
	const event = (extra: Partial<ToolResultEvent> = {}) =>
		({
			type: "tool_result",
			toolCallId: "1",
			toolName: "bash",
			input: { command: "npm ci" },
			content: [{ type: "text", text: FETCHES }],
			structuredContent: {
				output: `${FETCHES}\nnpm error boom`,
				truncated: false,
				exit_code: 1,
				wall_time_seconds: 1,
			},
			isError: true,
			details: undefined,
			...extra,
		}) as ToolResultEvent;

	it("names a file with the original and keeps the exit code", async () => {
		const result = await loadHandler()(event());
		const block = result?.content?.[0];
		const text = block?.type === "text" ? block.text : "";
		const path = /Full output: (.*)\]/.exec(text)?.[1] ?? "";
		try {
			expect(text).toBe(
				`npm error boom\n\n[Left out: download lines (80). Every error and warning is shown. Full output: ${path}]\n\nCommand exited with code 1`,
			);
			expect(readFileSync(path, "utf8")).toBe(`${FETCHES}\nnpm error boom`);
			expect(result?.details).toEqual({});
			expect(result?.structuredContent).toEqual(event().structuredContent);
		} finally {
			await rm(path, { force: true });
		}
	});

	it("leaves calls made by scripts and unfinished commands alone", async () => {
		const handler = loadHandler();
		expect(await handler(event({ parentToolCallId: "0" }))).toBeUndefined();
		expect(await handler(event({ structuredContent: undefined }))).toBeUndefined();
	});
});
