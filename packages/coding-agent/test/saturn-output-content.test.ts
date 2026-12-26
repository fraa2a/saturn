import { readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import type { JsonObject, JsonValue } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import { createEventBus } from "../src/core/event-bus.ts";
import type { ExtensionAPI, ToolResultEvent, ToolResultEventResult } from "../src/core/extensions/types.ts";
import { filterClaudeResult } from "../src/extensions/output-filters/claude.ts";
import { filterOutput, filterSearch } from "../src/extensions/output-filters/filter.ts";
import outputFiltersExtension from "../src/extensions/output-filters/index.ts";
import { compactJson } from "../src/extensions/output-filters/json.ts";
import { isPage, readPage } from "../src/extensions/output-filters/page.ts";
import { groupByFile } from "../src/extensions/output-filters/search.ts";
import { writeOutputFile } from "../src/utils/output-files.ts";

/** Reads the compact form back: the proof that a table loses nothing. */
function readCompact(text: string): JsonValue {
	const tables = new Map<string, JsonValue>();
	const [root, ...rest] = text.split("\n\n");
	for (const block of root!.startsWith("<table 1>, ") ? [root!, ...rest] : rest) {
		const [title, header, ...rows] = block.split("\n");
		const paths = readCells(header!, true);
		const records = rows.map((row) => {
			const record: JsonObject = {};
			readCells(row, false).forEach((cell, index) => {
				if (cell === undefined) return;
				const path = paths[index] as string[];
				let target = record;
				for (const key of path.slice(0, -1)) {
					if (!Object.hasOwn(target, key)) target[key] = {};
					target = target[key] as JsonObject;
				}
				// Plain assignment would drop a `__proto__` key.
				Object.defineProperty(target, path.at(-1)!, {
					value: cell,
					enumerable: true,
					configurable: true,
					writable: true,
				});
			});
			return record;
		});
		tables.set(title!.split(",")[0]!, records);
	}
	if (root!.startsWith("<table 1>")) return tables.get("<table 1>")!;
	const readRoot = (part: string): string =>
		part.replace(/"(?:[^"\\]|\\.)*"|<table \d+>|json\((.*?)\)(?=[,}\]])/g, (token, inner?: string) => {
			if (inner !== undefined) return JSON.stringify(readRoot(inner));
			return token.startsWith("<") ? JSON.stringify(tables.get(token)) : token;
		});
	return JSON.parse(readRoot(root!)) as JsonValue;
}

/** Splits a row into JSON values, or a header into key paths. An empty cell is undefined. */
function readCells(row: string, isHeader: boolean): unknown[] {
	const cells: unknown[] = [];
	let i = 0;
	for (;;) {
		const start = i;
		let depth = 0;
		for (; i < row.length && (depth > 0 || row[i] !== ","); i++) {
			if (row[i] === '"') for (i++; row[i] !== '"'; i++) if (row[i] === "\\") i++;
			if ("[{".includes(row[i]!)) depth++;
			if ("]}".includes(row[i]!)) depth--;
		}
		const cell = row.slice(start, i);
		if (isHeader) {
			const keys = cell.match(/"(?:[^"\\]|\\.)*"|[^."]+/g) ?? [];
			cells.push(keys.map((key) => (key.startsWith('"') ? JSON.parse(key) : key)));
		} else if (cell === "") cells.push(undefined);
		else {
			try {
				cells.push(JSON.parse(cell));
			} catch {
				cells.push(cell);
			}
		}
		if (i >= row.length) return cells;
		i++;
	}
}

const rows = (count: number, row: (i: number) => JsonObject) => Array.from({ length: count }, (_, i) => row(i));

describe("compact JSON", () => {
	it("writes arrays of objects as tables", () => {
		const value = { total: 5, items: rows(5, (i) => ({ id: i, name: `n${i}`, owner: { team: "core" } })) };
		expect(compactJson(JSON.stringify(value, null, 2))).toEqual({
			text: '{"total":5,"items":<table 1>}\n\n<table 1>, 5 rows\nid,name,owner.team\n0,n0,core\n1,n1,core\n2,n2,core\n3,n3,core\n4,n4,core',
			hasTables: true,
			hasInnerJson: false,
		});
	});

	it("keeps every value, whatever it looks like", () => {
		// Texts that could be taken for another type, a separator or a table.
		const odd = [
			"",
			" a",
			"a ",
			"a,b",
			'q"q',
			"null",
			"true",
			"12",
			"-1.5e3",
			"[x",
			"{",
			"<table 1>",
			"l\nm",
			"\t",
			"\\",
			"è 日本",
			"a.b",
		];
		const values: JsonValue[] = [...odd, 0, -1.5, true, null, [], {}, [1, "a,b"], { k: "v,w" }];
		let seed = 7;
		const pick = (size: number) => {
			seed = (seed * 48271) % 2147483647;
			return seed % size;
		};
		const keys = ["id", "a.b", "x y", "c,d", "", "__proto__", "nested"];
		for (let round = 0; round < 300; round++) {
			const items = rows(5 + pick(4), () => {
				const entries = keys.filter(() => pick(3) > 0).map((key) => [key, values[pick(values.length)]!] as const);
				return Object.fromEntries([
					...entries,
					["owner", { team: values[pick(values.length)]!, "p.q": 1 }],
					["longer key", 1],
				]);
			});
			const value = round % 2 ? items : { before: "<table 1>", items, after: [items, 3] };
			const compact = compactJson(JSON.stringify(value, null, 2));
			expect(readCompact(compact!.text)).toEqual(value);
		}
	});

	it("reads JSON inside a text, and writes data sent twice once", () => {
		const items = rows(20, (i) => ({ id: i, name: `service-${i}`, state: "running" }));
		const result = { content: [{ type: "text", text: JSON.stringify(items) }], structuredContent: { items } };
		const compact = compactJson(JSON.stringify(result))!.text;
		expect(compact.split("\n")[0]).toBe(
			'{"content":[{"type":"text","text":json(<table 1>)}],"structuredContent":{"items":<table 1>}}',
		);
		expect(readCompact(compact)).toEqual(result);
	});

	it("reads one object per line", () => {
		const items = rows(6, (i) => ({ level: "info", id: i }));
		expect(readCompact(compactJson(items.map((item) => JSON.stringify(item)).join("\n"))!.text)).toEqual(items);
	});

	it.each([
		["a repeated key", '{"a":1,"a":2}'],
		["a number parsing would change", '{"id":12345678901234567890}'],
		["a written fraction", '{"a":1.0}'],
		["text around it", 'done {"a":1}'],
	])("declines %s", (_name, source) => expect(compactJson(source)).toBeUndefined());

	it("leaves tables with many columns as JSON", () => {
		const wide = rows(6, () => Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`k${i}`, i])));
		expect(compactJson(JSON.stringify(wide))).toEqual({
			text: JSON.stringify(wide),
			hasTables: false,
			hasInnerJson: false,
		});
	});
});

describe("search results", () => {
	it("prints each file once, with context rows", () => {
		const lines = ["src/a-1.ts:3:one: two", "src/a-1.ts-4-next", "--", "C:\\x\\b.ts:12:three"];
		expect(groupByFile(lines)).toEqual(["src/a-1.ts", "3:one: two", "4-next", "--", "C:\\x\\b.ts", "12:three"]);
	});

	it.each([
		["log lines", ["2026-01-05T08:00:01.000Z info a.b", "2026-01-05T08:00:02.000Z info"]],
		["one file with line numbers", ["12:34:text", "13:35:text"]],
		["a line it cannot place", ["src/a.ts:3:one", "warning: something"]],
	])("leaves %s alone", (_name, lines) => expect(groupByFile(lines)).toBeUndefined());
});

describe("web pages", () => {
	const PAGE = `<!DOCTYPE html><html><head><title>Docs &amp; more</title><style>p{color:red}</style></head><body>
<script>if (a < b) document.write("<p>no</p>")</script><h2>Install</h2><p>Run <b>this</b> in a&nbsp;shell, or
read <a href="/guide?a=1&amp;b=2">the guide</a> <a href="#top">up</a>.</p><pre><code>npm ci
  --flag &lt;x&gt;</code></pre><ul><li><p>one</p></li><li>two</li></ul>
<table><tr><th>Name</th><td>Saturn</td></tr></table><img alt="Rings" src="r.png"><p>${"Text. ".repeat(100)}</p></body></html>`;

	it("keeps what a reader sees", () => {
		expect(readPage(PAGE)?.split("\n\nText.")[0]).toBe(
			"Docs & more\n\n## Install\n\nRun this in a shell, or read [the guide](/guide?a=1&b=2) up.\n```\nnpm ci\n  --flag <x>\n```\n- one\n- two\nName | Saturn |\n[image: Rings]",
		);
	});

	it("declines pages built by scripts and text that is not a page", () => {
		expect(readPage('<html><body><div id="app"></div><script>start()</script></body></html>')).toBeUndefined();
		expect(isPage("The <html> tag")).toBe(false);
	});

	it("reads many comments at once", () => {
		expect(isPage(`${"<!-- a -->\n".repeat(1000)}<html>`)).toBe(true);
		expect(isPage(`<!--${"--><!--".repeat(1000)}`)).toBe(false);
	});

	it("shortens downloads and not the user's own pages", () => {
		const long = PAGE.replace("p{color:red}", "p{color:red}".repeat(200));
		expect(filterOutput("curl -s https://example.com/docs", long)?.removed).toEqual([
			"the page's markup and scripts",
		]);
		expect(filterOutput("curl -s http://localhost:3000/", long)).toBeUndefined();
		expect(filterOutput("node render.js", long)).toBeUndefined();
	});
});

describe("Claude Code results", () => {
	const json = JSON.stringify(
		rows(100, (i) => ({ id: i, name: `service-${i}`, state: "running" })),
		null,
		2,
	);
	const shell = { stdout: json, stderr: "", interrupted: false };

	it("shortens shell output, searches and MCP text and keeps the other fields", async () => {
		const compact = expect.stringContaining("<table 1>, 100 rows");
		expect(await filterClaudeResult("Bash", { command: "node list.mjs" }, shell)).toEqual({
			...shell,
			stdout: compact,
		});
		const image = { type: "image", source: {} };
		expect(await filterClaudeResult("mcp__ops__list", {}, [{ type: "text", text: json }, image])).toEqual([
			{ type: "text", text: compact },
			image,
		]);
		const path = "packages/coding-agent/src/modes/interactive/interactive-mode.ts";
		const content = Array.from({ length: 30 }, (_, i) => `${path}:${i}:match`).join("\n");
		expect(await filterClaudeResult("Grep", {}, { mode: "content", content, numLines: 30 })).toEqual({
			mode: "content",
			content: `${path}\n${content.replaceAll(`${path}:`, "")}`,
			numLines: 30,
		});
	});

	it("shows saved output whole once it is short", async () => {
		const { path } = await cutResult(json);
		try {
			const saved = { ...shell, stdout: json.slice(0, 2000), persistedOutputPath: path, persistedOutputSize: 9 };
			expect(await filterClaudeResult("Bash", { command: "node list.mjs" }, saved)).toEqual({
				...shell,
				stdout: expect.stringContaining("99,service-99,running"),
			});
			expect(await filterClaudeResult("Bash", { command: "cat list.json" }, saved)).toBeUndefined();
		} finally {
			await rm(path, { force: true });
		}
	});

	it("leaves files and unknown shapes alone", async () => {
		const run = { command: "node list.mjs" };
		expect(await filterClaudeResult("Bash", run, { output: json })).toBeUndefined();
		expect(await filterClaudeResult("Read", {}, { content: json })).toBeUndefined();
		expect(await filterClaudeResult("mcp__ops__list", {}, { content: json })).toBeUndefined();
	});
});

describe("tool results", () => {
	const items = rows(400, (i) => ({ id: i, name: `service-${i}`, region: "eu-south", state: "running" }));
	const json = JSON.stringify(items, null, 2);

	it("removes curl's progress from the middle of a document", () => {
		const header = "  % Total    % Received % Xferd  Average Speed  Time    Time    Time   Current\r\n";
		const columns = "                                 Dload  Upload  Total   Spent   Left   Speed\r\n";
		const row = `\r100  22926 100  22926   0      0  73726      0`.padEnd(78);
		const output = `${header}${columns}${row}${json.slice(0, 900)}${row}${row}\r\n${json.slice(900)}`;
		expect(readCompact(filterOutput("curl https://api.example.com/x", output)!.text)).toEqual(items);
	});

	it("finds JSON after the lines of another command", () => {
		const text = filterOutput("ls && node list.mjs", `api.mjs\nlist.mjs\n${json}`)!.text;
		expect(text.startsWith("api.mjs\nlist.mjs\n<table 1>, 400 rows")).toBe(true);
		expect(filterOutput("node list.mjs && echo done", `${json}\ndone`)).toBeUndefined();
	});

	it("leaves JSON files shown for an edit alone", () => {
		expect(filterOutput("cat servers.json", json)).toBeUndefined();
	});

	async function run(event: Partial<ToolResultEvent>): Promise<ToolResultEventResult | undefined> {
		let result: Promise<ToolResultEventResult | undefined> | undefined;
		const pi = {
			on: (
				_name: string,
				handler: (event: Partial<ToolResultEvent>) => Promise<ToolResultEventResult | undefined>,
			) => {
				result = handler(event);
			},
			events: createEventBus(),
		};
		outputFiltersExtension(pi as unknown as ExtensionAPI);
		return result;
	}
	const textOf = (result: ToolResultEventResult | undefined) =>
		(result?.content ?? []).map((block) => (block.type === "text" ? block.text : "")).join("\n");

	it("shows a long MCP result whole once it is compact", async () => {
		const { path, cut } = await cutResult(json);
		try {
			const result = await run({
				toolName: "mcp__ops__list",
				content: [{ type: "text", text: cut }],
				details: { server: "ops", tool: "list", fullOutputPath: path },
			});
			const text = textOf(result);
			expect(text).toMatch(/^\[JSON with arrays as tables/);
			expect(readCompact(text.slice(text.indexOf("<table 1>")))).toEqual(items);
			expect(result?.details).toEqual({ server: "ops", tool: "list", fullOutputPath: undefined });
		} finally {
			await rm(path, { force: true });
		}
	});

	it("shortens the MCP result a script returns and keeps the script's status", async () => {
		const returned = JSON.stringify({ content: [{ type: "text", text: json }] });
		const { path, cut } = await cutResult(returned, 8000);
		try {
			const content = [status(), { type: "text" as const, text: cut }];
			const calls = [{ id: "1/1", name: "mcp__ops__list", args: "{}", status: "ok" }];
			const result = await run({ toolName: "codemode", content, details: { calls, fullOutputPath: path } });
			expect(
				await run({ toolName: "codemode", content, details: { calls: [], fullOutputPath: path } }),
			).toBeUndefined();
			expect(result?.content?.[0]).toEqual(status());
			expect(textOf(result)).toContain('{"content":[{"type":"text","text":json(<table 1>)}]}');
			expect(textOf(result)).toContain("all but the first");
			expect(textOf(result).length).toBeLessThan(cut.length + 500);
		} finally {
			await rm(path, { force: true });
		}
	});

	it("keeps the original of a cut MCP page readable", async () => {
		const page = `<!doctype html><html><body>${"<p class='x'>A paragraph of text.</p>".repeat(1500)}</body></html>`;
		const { path, cut } = await cutResult(page);
		try {
			const text = textOf(
				await run({
					toolName: "mcp__web__get",
					content: [{ type: "text", text: cut }],
					details: { server: "web", tool: "get", fullOutputPath: path },
				}),
			);
			expect(text).toContain(`Full output: ${path}`);
			expect(readFileSync(path, "utf8")).toBe(page);
		} finally {
			await rm(path, { force: true });
		}
	});

	it("groups the grep tool's matches and keeps its notices", async () => {
		const path = "packages/coding-agent/src/modes/interactive/interactive-mode.ts";
		const matches = Array.from({ length: 30 }, (_, i) => `${path}:${i}: match`);
		const event = {
			toolName: "grep",
			content: [{ type: "text" as const, text: `${matches.join("\n")}\n\n[30 matches limit reached]` }],
		};
		expect(textOf(await run(event))).toBe(
			`${path}\n${matches.map((line) => line.slice(path.length + 1)).join("\n")}\n\n[30 matches limit reached]`,
		);
		expect(filterSearch("a.ts:1:x")).toBeUndefined();
	});
});

const status = () => ({ type: "text" as const, text: "Script completed\nWall time 0.3 seconds\nOutput:\n" });

/** A result cut to `limit` characters, and the file that holds all of it. */
async function cutResult(text: string, limit = 20_000): Promise<{ path: string; cut: string }> {
	return {
		path: await writeOutputFile("saturn-test", ".txt", text),
		cut: `Warning: truncated output\n${text.slice(0, limit)}`,
	};
}
