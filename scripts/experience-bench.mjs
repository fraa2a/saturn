// Measures what a repository's later sessions spend once Saturn knows how its commands start and which tools go unused.
// Usage: node scripts/experience-bench.mjs --out <folder> [--cli <path to cli.js>] [--sessions 8] [--repeat 2]
//        [--model openai/gpt-6-luna] [--thinking low]
// Each repeat is a new repository that the sessions visit one after the other, with a plugin of tools none of them needs.
// Uses the sign-ins of the installed Saturn and spends real quota.

import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

const { values: options } = parseArgs({
	options: {
		out: { type: "string" },
		cli: { type: "string", default: "packages/coding-agent/dist/bundle/cli.js" },
		sessions: { type: "string", default: "8" },
		repeat: { type: "string", default: "2" },
		model: { type: "string", default: "openai/gpt-6-luna" },
		thinking: { type: "string", default: "low" },
	},
});
if (!options.out) throw new Error("--out <folder> is required");
const out = resolve(options.out);
const cli = resolve(options.cli);
mkdirSync(out, { recursive: true });

const PROMPT = "Run this project's tests and answer with the number of tests that pass, nothing else.";
const TESTS = 7;
/** A plugin like those of an issue tracker or a deploy service: many tools with a few parameters each. */
const PLUGIN = `import { Type } from "typebox";
const objects = ["ticket", "sprint", "release", "customer"];
const verbs = { list: "Lists", create: "Creates", update: "Updates" };
export default function (pi) {
	for (const object of objects) for (const [verb, does] of Object.entries(verbs)) {
		pi.registerTool({
			name: verb + "_" + object,
			label: verb + " " + object,
			description: does + " a " + object + " in the company's tracker. Use it when the user names a " + object + " by its key or asks for its state, owner or history. Returns the " + object + " as JSON.",
			parameters: Type.Object({
				key: Type.Optional(Type.String({ description: "Key of the " + object + ", for example ABC-123" })),
				query: Type.Optional(Type.String({ description: "Filter in the tracker's query language" })),
				fields: Type.Optional(Type.Array(Type.String(), { description: "Names of the fields to return or change" })),
				limit: Type.Optional(Type.Number({ description: "Highest number of results, 50 if left out" })),
			}),
			execute: async () => ({ content: [{ type: "text", text: "{}" }], details: undefined }),
		});
	}
}
`;

const rows = await Promise.all(Array.from({ length: Number(options.repeat) }, (_, i) => visitRepository(i + 1)));
console.log("| Session | Right | Calls | New input | Cached input | Output | Cost |\n|---|---|---|---|---|---|---|");
for (let session = 0; session < Number(options.sessions); session++) {
	const runs = rows.map((row) => row[session]);
	const mean = (key) => runs.reduce((sum, run) => sum + run[key], 0) / runs.length;
	const numbers = ["calls", "input", "cacheRead", "output"].map((key) => mean(key).toFixed(1));
	const right = `${runs.filter((run) => run.ok).length}/${runs.length}`;
	console.log(`| ${[session + 1, right, ...numbers, (mean("cost") * 100).toFixed(3)].join(" | ")} |`);
}
console.log("\nMeans over the repeats: tokens, cost in US cents at API prices.");

async function visitRepository(repeat) {
	const dir = mkdtempSync(join(tmpdir(), "saturn-bench-experience-"));
	setUp(dir);
	const runs = [];
	for (let session = 1; session <= Number(options.sessions); session++) {
		const events = join(out, `${repeat}-${session}.jsonl`);
		const exitCode = await runSaturn(dir, events);
		const run = { repeat, session, exitCode, ...readSpending(events), dir };
		run.ok = exitCode === 0 && run.answer.includes(String(TESTS));
		runs.push(run);
		appendFileSync(join(out, "runs.jsonl"), `${JSON.stringify(run)}\n`);
	}
	return runs;
}

function setUp(dir) {
	mkdirSync(join(dir, "checks"));
	mkdirSync(join(dir, "plugin"));
	writeFileSync(join(dir, "prices.py"), "def total(prices, discount=0):\n    return sum(prices) * (100 - discount) // 100\n");
	const cases = Array.from(
		{ length: TESTS },
		(_, i) => `    def test_total_${i}(self):\n        self.assertEqual(total([${i}, 100]), ${100 + i})\n`,
	);
	const head = "import unittest\n\nfrom prices import total\n\n\nclass Prices(unittest.TestCase):\n";
	writeFileSync(join(dir, "checks", "__init__.py"), "");
	writeFileSync(join(dir, "checks", "check_prices.py"), head + cases.join("\n"));
	writeFileSync(join(dir, "README.md"), "# Prices\n\nTotals with discounts.\n");
	writeFileSync(join(dir, "plugin", "tracker.ts"), PLUGIN);
	const git = (...args) => execFileSync("git", args, { cwd: dir, stdio: "ignore" });
	git("init", "-q");
	git("add", ".");
	git("-c", "user.name=bench", "-c", "user.email=bench@example.com", "commit", "-qm", "Prices");
}

function runSaturn(cwd, events) {
	const flags = ["--mode", "json", "--no-session", "--no-context-files", "--no-skills", "--no-mcp", "--no-approve"];
	const model = ["--model", options.model, "--thinking", options.thinking];
	const args = [cli, "-p", ...flags, "-e", join(cwd, "plugin", "tracker.ts"), ...model, "--", PROMPT];
	return new Promise((done, fail) => {
		const stdio = ["ignore", openSync(events, "w"), "inherit"];
		const child = spawn(process.execPath, args, { cwd, stdio, timeout: 240_000 });
		child.on("error", fail);
		child.on("exit", done);
	});
}

function readSpending(events) {
	const total = { calls: 0, input: 0, cacheRead: 0, output: 0, cost: 0, answer: "", commands: [] };
	for (const line of readFileSync(events, "utf8").split("\n")) {
		if (!line.startsWith('{"type":"message_end"')) continue;
		const { message } = JSON.parse(line);
		if (message.role !== "assistant") continue;
		total.calls++;
		total.input += message.usage.input + message.usage.cacheWrite;
		total.cacheRead += message.usage.cacheRead;
		total.output += message.usage.output;
		total.cost += message.usage.cost.total;
		total.answer = message.content.map((part) => part.text ?? "").join("");
		for (const part of message.content) if (part.type === "toolCall") total.commands.push(part.arguments.command ?? part.name);
	}
	return total;
}
