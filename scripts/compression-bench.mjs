// Measures what Saturn spends on eleven small tasks, to compare runs with and without output compression.
// Usage: node scripts/compression-bench.mjs --out <folder> [--model openai/gpt-6-luna] [--thinking low] [--repeat 3]
//        [--tasks tests,diff] [--jobs 3] [--cli <path to cli.js>]
// Uses the sign-ins of the installed Saturn and spends real quota. Writes `runs.jsonl` and each run's events to --out.
// The projects stay in the system's temporary folder, to look at after a failed run.

import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, openSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { TASKS } from "./compression-tasks.mjs";

const TIMEOUT_MS = 240_000;

const { values: options } = parseArgs({
	options: {
		out: { type: "string" },
		model: { type: "string", default: "openai/gpt-6-luna" },
		thinking: { type: "string", default: "low" },
		repeat: { type: "string", default: "3" },
		tasks: { type: "string" },
		jobs: { type: "string", default: "3" },
		cli: { type: "string", default: "packages/coding-agent/dist/bundle/cli.js" },
	},
});
if (!options.out) throw new Error("--out <folder> is required");
const out = resolve(options.out);
const cli = resolve(options.cli);
const version = execFileSync(process.execPath, [cli, "--version"], { encoding: "utf8" }).trim();
mkdirSync(out, { recursive: true });

const names = options.tasks?.split(",");
const tasks = TASKS.filter((task) => !names || names.includes(task.id));
const queue = [];
for (let round = 1; round <= Number(options.repeat); round++) {
	for (const task of tasks) queue.push({ task, round });
}
const runs = [];
await Promise.all(
	Array.from({ length: Number(options.jobs) }, async () => {
		for (let next = queue.shift(); next; next = queue.shift()) {
			const run = await measure(next.task, next.round);
			runs.push(run);
			appendFileSync(join(out, "runs.jsonl"), `${JSON.stringify(run)}\n`);
			console.log(`${run.task} ${run.round}: ${run.ok ? "ok" : "FAILED"}, ${run.calls} calls, ${run.dir}`);
		}
	}),
);
printSummary();

/** Runs one task in a new folder and returns its outcome and cost. */
async function measure(task, round) {
	const dir = mkdtempSync(join(tmpdir(), `saturn-bench-${task.id}-`));
	const events = join(out, `${task.id}-${round}.jsonl`);
	task.setup(dir);
	const started = Date.now();
	const exitCode = await runSaturn(dir, task.prompt, events);
	const seconds = (Date.now() - started) / 1000;
	const { answer, ...spent } = readSpending(events);
	const ok = exitCode === 0 && task.check(dir, answer);
	const { model, thinking } = options;
	return { task: task.id, round, ok, exitCode, seconds, ...spent, model, thinking, version, dir };
}

function runSaturn(cwd, prompt, events) {
	const flags = ["--mode", "json", "--no-session", "--no-context-files", "--no-skills", "--no-mcp", "--no-approve"];
	const args = [cli, "-p", ...flags, "--model", options.model, "--thinking", options.thinking, "--", prompt];
	return new Promise((done, fail) => {
		const stdio = ["ignore", openSync(events, "w"), "inherit"];
		const child = spawn(process.execPath, args, { cwd, stdio, timeout: TIMEOUT_MS });
		child.on("error", fail);
		child.on("exit", done);
	});
}

/** Adds up the usage of every model call and the text the tools gave back. */
function readSpending(events) {
	const total = { calls: 0, input: 0, cacheRead: 0, output: 0, cost: 0, toolChars: 0, resentToolChars: 0 };
	let answer = "";
	for (const line of readFileSync(events, "utf8").split("\n")) {
		if (!line.startsWith('{"type":"message_end"')) continue;
		const { message } = JSON.parse(line);
		if (message.role !== "assistant" && message.role !== "toolResult") continue;
		const text = message.content.map((part) => part.text ?? "").join("\n");
		if (message.role === "toolResult") {
			total.toolChars += text.length;
			continue;
		}
		answer = text;
		total.calls++;
		total.input += message.usage.input + message.usage.cacheWrite;
		total.cacheRead += message.usage.cacheRead;
		total.output += message.usage.output;
		total.cost += message.usage.cost.total;
		// Every call sends all the earlier tool output again.
		total.resentToolChars += total.toolChars;
	}
	return { ...total, answer };
}

function printSummary() {
	const mean = (list, key) => list.reduce((sum, run) => sum + run[key], 0) / list.length;
	const row = (name, list) => {
		const passed = list.filter((run) => run.ok).length;
		const numbers = ["calls", "input", "cacheRead", "output", "toolChars"].map((key) => mean(list, key).toFixed(0));
		const costs = list.map((run) => run.cost * 100);
		const range = `${Math.min(...costs).toFixed(3)} to ${Math.max(...costs).toFixed(3)}`;
		const cells = [name, `${passed}/${list.length}`, ...numbers, (mean(list, "cost") * 100).toFixed(3), range];
		return `| ${cells.join(" | ")} | ${mean(list, "seconds").toFixed(0)} |`;
	};
	console.log("\n| Task | Passed | Calls | New input | Cached input | Output | Tool output | Cost | Cost range | Seconds |");
	console.log("|---|---|---|---|---|---|---|---|---|---|");
	for (const task of tasks) {
		console.log(
			row(
				task.id,
				runs.filter((run) => run.task === task.id),
			),
		);
	}
	console.log(row("all", runs));
	const sum = (key) => runs.reduce((total, run) => total + run[key], 0);
	const share = sum("resentToolChars") / 4 / (sum("input") + sum("cacheRead"));
	console.log("\nMeans per run: tokens, tool output in characters, cost in US cents at API prices.");
	console.log(`Total $${sum("cost").toFixed(4)}. Tool output is about ${(share * 100).toFixed(0)}% of all input.`);
}
