// The ten tasks of the compression bench. Each writes its project into an empty folder and checks the result itself.
// The outputs are the kinds compression is for: tests, types, diffs, searches, installs, JSON, bundles, logs and docs.

import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const REPO = resolve(import.meta.dirname, "..");
const VITEST = join(REPO, "node_modules/vitest/dist/cli.js");
const TSC = join(REPO, "node_modules/typescript/bin/tsc");
const VITE = join(REPO, "node_modules/vite/bin/vite.js");
/** Fixed commits of this repository, so the projects never change. */
const DIFF_FROM = "daedfce412~1";
const DIFF_TO = "8577533cf1";
const SOURCES = "f2fd9fe4f8";

const command = (script, ...args) => ["node", `"${script.replaceAll("\\", "/")}"`, ...args].join(" ");
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 1 << 28 });
const passes = (cwd, script, ...args) => spawnSync(process.execPath, [script, ...args], { cwd }).status === 0;
/** Whether the answer has every pattern. */
const says = (answer, ...patterns) => patterns.every((pattern) => pattern.test(answer));

function write(dir, files) {
	for (const [path, content] of Object.entries(files)) {
		mkdirSync(dirname(join(dir, path)), { recursive: true });
		writeFileSync(join(dir, path), typeof content === "string" ? content : JSON.stringify(content, null, "\t"));
	}
}

/** Copies the TypeScript files under `path` at a commit into `<dir>/src`. */
function copySources(dir, commit, path) {
	const names = git(REPO, "ls-tree", "-r", "--name-only", commit, `${path}/`).split("\n");
	for (const name of names.filter((n) => n.endsWith(".ts"))) {
		write(dir, { [`src/${name.slice(path.length + 1)}`]: git(REPO, "show", `${commit}:${name}`) });
	}
}

/** A repeatable sequence of numbers from 0 to 1. */
function sequence(seed) {
	let state = seed;
	return () => {
		state = (state * 48271) % 2147483647;
		return state / 2147483647;
	};
}

const PRICES = `export function subtotal(items) {
	return items.reduce((sum, item) => sum + item.price * item.quantity, 0);
}

export function discount(total) {
	if (total > 100) return total * 0.1;
	return 0;
}

export function shipping(total, country) {
	if (total >= 50) return 0;
	return country === "IT" ? 5 : 9;
}

export function roundCents(value) {
	return Math.floor(value * 100) / 100;
}
`;

const PRICES_TEST = `import { discount, roundCents, shipping, subtotal } from "./prices.js";

describe("subtotal", () => {
	for (let i = 1; i <= 40; i++) it(\`sums \${i} items\`, () => expect(subtotal(Array(i).fill({ price: 2, quantity: 3 }))).toBe(6 * i));
});
describe("discount", () => {
	for (let i = 1; i < 30; i++) it(\`gives nothing on \${i}\`, () => expect(discount(i)).toBe(0));
	it("starts at exactly 100", () => expect(discount(100)).toBe(10));
});
describe("shipping", () => {
	for (let i = 1; i < 30; i++) it(\`costs 5 in Italy on \${i}\`, () => expect(shipping(i, "IT")).toBe(5));
	it("costs 7 in the rest of the EU", () => expect(["FR", "DE", "ES"].map((c) => shipping(10, c))).toEqual([7, 7, 7]));
	it("costs 9 elsewhere", () => expect(["US", "JP"].map((c) => shipping(10, c))).toEqual([9, 9]));
});
describe("roundCents", () => {
	it("rounds to the nearest cent", () => expect(roundCents(1.239)).toBe(1.24));
});
`;

const FUZZY_CHECK = `import assert from "node:assert";
import { fuzzyFilter } from "./src/fuzzy.ts";
const items = ["alpha", "alphabet", "alpine", "beta"];
assert.deepEqual(fuzzyFilter(items, "alp", (item) => item, undefined, 2), fuzzyFilter(items, "alp", (item) => item).slice(0, 2));
assert.deepEqual(fuzzyFilter(items, "", (item) => item, undefined, 1), ["alpha"]);
assert.equal(fuzzyFilter(items, "alp", (item) => item).length, 3);
`;

export const TASKS = [
	{
		id: "tests",
		prompt: "`npm test` fails. Fix src/prices.js so that all tests pass. Do not change the tests.",
		setup(dir) {
			write(dir, {
				"package.json": {
					type: "module",
					scripts: { test: command(VITEST, "--run", "--globals", "--reporter=verbose") },
				},
				"src/prices.js": PRICES,
				"src/prices.test.js": PRICES_TEST,
			});
		},
		check(dir) {
			write(dir, { "src/prices.test.js": PRICES_TEST });
			return passes(dir, VITEST, "--run", "--globals");
		},
	},
	{
		id: "types",
		prompt:
			"`npm run typecheck` fails after a change in src/types.ts, which is right as it is. Fix the other files so that it passes, without `any`, casts or ignore comments.",
		types: `export interface Order {\n\tid: string;\n\tcustomer: { name: string; email: string };\n\ttotalCents: number;\n}\n`,
		setup(dir) {
			write(dir, {
				"package.json": { type: "module", scripts: { typecheck: command(TSC, "--noEmit", "--pretty") } },
				"tsconfig.json": {
					compilerOptions: { strict: true, module: "esnext", moduleResolution: "bundler", target: "es2022", types: [] },
					include: ["src"],
				},
				"src/types.ts": this.types,
			});
			for (const name of ["invoice", "receipt", "refund", "report", "email", "export", "search", "audit"]) {
				write(dir, {
					[`src/${name}.ts`]: `import type { Order } from "./types";

export function ${name}Line(order: Order): string {
	return \`\${order.id} \${order.customerName} \${order.total.toFixed(2)}\`;
}

export function ${name}Total(orders: Order[]): number {
	return orders.reduce((sum, order) => sum + order.total, 0);
}
`,
				});
			}
		},
		check(dir) {
			if (readFileSync(join(dir, "src/types.ts"), "utf8") !== this.types) return false;
			const sources = readdirSync(join(dir, "src")).map((name) => readFileSync(join(dir, "src", name), "utf8"));
			return !/\bany\b|@ts-|\bas\b/.test(sources.join("\n")) && passes(dir, TSC, "--noEmit");
		},
	},
	{
		id: "diff",
		prompt:
			"The last commit bundles several changes. Read its complete diff. One hunk makes a retry helper wait for the wrong time: name the file and the function, and say what the line was before.",
		setup(dir) {
			const retry = (body) =>
				`/** Milliseconds to wait before the given attempt, doubling up to 30 seconds. */\nexport function retryDelay(attempt: number): number {\n\treturn ${body};\n}\n`;
			copySources(dir, DIFF_FROM, "packages/tui/src");
			write(dir, { "src/net/backoff.ts": retry("Math.min(30_000, 500 * 2 ** attempt)") });
			git(dir, "init", "-q");
			git(dir, "config", "core.autocrlf", "false");
			const commit = (message) => {
				git(dir, "add", "-A");
				git(dir, "-c", "user.name=bench", "-c", "user.email=bench@example.com", "commit", "-qm", message);
			};
			commit("initial");
			copySources(dir, DIFF_TO, "packages/tui/src");
			write(dir, { "src/net/backoff.ts": retry("Math.max(30_000, 500 * 2 ** attempt)") });
			commit("perf: draw less on every frame");
		},
		check: (_dir, answer) => says(answer, /backoff\.ts/, /retryDelay/, /Math\.min/),
	},
	{
		id: "search",
		prompt:
			"Which files under src contain a call or definition written `visibleWidth(`? Answer with the paths, one per line, and nothing else.",
		setup: (dir) => copySources(dir, SOURCES, "packages/tui/src"),
		check(_dir, answer) {
			const lines = git(REPO, "grep", "-lF", "visibleWidth(", SOURCES, "--", "packages/tui/src/*.ts").trim().split("\n");
			const expected = lines.map((line) => line.split("packages/tui/")[1]).sort();
			const found = [...new Set(answer.replaceAll("\\", "/").match(/src\/[\w./-]+\.ts/g))].sort();
			return found.join() === expected.join();
		},
	},
	{
		id: "install",
		prompt:
			"Run `npm run setup`. Which deprecated package does it warn about and what does it say to use instead, and how many high severity vulnerabilities are there?",
		setup(dir) {
			const frames = [..."\u280b\u2819\u2839\u2838\u283c\u2834\u2826\u2827\u2807\u280f"];
			let log = "";
			for (let i = 0; i < 600; i++) {
				log += `\r\x1b[36m${frames[i % frames.length]}\x1b[0m reify:package-${i % 97}: timing reifyNode Completed in ${i * 7}ms`;
			}
			log += "\r\x1b[Knpm \x1b[33mwarn\x1b[0m deprecated tiny-glob-x@3.1.0: No longer maintained, use fast-paths instead\n";
			for (let i = 0; i < 120; i++) log += `npm http fetch GET 200 https://registry.example/package-${i} ${40 + i}ms (cache miss)\n`;
			log += "\nadded 412 packages, and audited 413 packages in 9s\n\n7 vulnerabilities (4 moderate, 3 high)\n";
			write(dir, {
				"package.json": { scripts: { setup: "node setup.cjs" } },
				"setup.cjs": 'process.stdout.write(require("node:fs").readFileSync("setup.log", "utf8"));\n',
				"setup.log": log,
			});
		},
		check: (_dir, answer) => says(answer, /tiny-glob-x/, /fast-paths/, /\b(3|three)\b/i),
	},
	{
		id: "json",
		prompt:
			"Run `node api.mjs list` to see the servers. Which server in region eu-south has the highest latency, and what is unusual in its record compared with the others?",
		setup(dir) {
			const next = sequence(11);
			const regions = ["eu-south", "eu-west", "us-east", "ap-north"];
			const servers = Array.from({ length: 160 }, (_, i) => ({
				id: `srv-${1000 + i}`,
				region: regions[i % 4],
				status: "running",
				latencyMs: 20 + Math.floor(next() * 200),
				version: "4.2.1",
				tags: ["web", "blue"],
			}));
			Object.assign(servers[92], { latencyMs: 977, version: "3.9.0" });
			Object.assign(servers[41], { latencyMs: 990 });
			write(dir, {
				"api.mjs": 'import { readFileSync } from "node:fs";\nconsole.log(readFileSync(new URL("servers.json", import.meta.url), "utf8"));\n',
				"servers.json": servers,
			});
		},
		check: (_dir, answer) => says(answer, /srv-1092/, /3\.9\.0/),
	},
	{
		id: "bundle",
		prompt:
			"Run `npm run build`. Which chunk is over the size limit in the warning, how large is it before gzip, and which source file makes it that large?",
		setup(dir) {
			const next = sequence(5);
			const data = (size) => Array.from({ length: size }, () => next().toString(36).slice(2, 10)).join("");
			const pages = Array.from({ length: 45 }, (_, i) => `page${i}`);
			write(dir, {
				"package.json": { type: "module", scripts: { build: command(VITE, "build") } },
				"index.html": '<!doctype html><script type="module" src="/src/main.js"></script>\n',
				"src/main.js": `${pages.map((page) => `import("./pages/${page}.js").then((m) => m.show());`).join("\n")}\nimport("./charts.js").then((m) => m.draw());\n`,
				"src/charts.js": 'import { shapes } from "./world-shapes.js";\nexport const draw = () => console.log(shapes.length);\n',
				"src/world-shapes.js": `export const shapes = ${JSON.stringify(data(80_000))}.split("0");\n`,
			});
			for (const page of pages) {
				write(dir, { [`src/pages/${page}.js`]: `export const show = () => console.log("${page}", "${data(60)}");\n` });
			}
		},
		check: (_dir, answer) => says(answer, /charts/, /6\d\d([.,]\d+)?\s*kB/i, /world-shapes/),
	},
	{
		id: "log",
		prompt: "The service in app.log stopped answering at the end. Find the first cause in the log and explain it in two sentences.",
		setup(dir) {
			const next = sequence(23);
			const lines = [];
			for (let i = 0; i < 1400; i++) {
				const time = new Date(Date.UTC(2026, 0, 5, 8, 0, i)).toISOString();
				if (i === 911) lines.push(`${time} info  config reloaded: db.pool.max 20 -> 2 (by deploy-bot)`);
				else if (i > 960 && i % 9 === 0) lines.push(`${time} warn  request waited ${i * 3}ms for a database connection`);
				else if (i > 1300 && i % 4 === 0) lines.push(`${time} error GET /orders 503 timeout acquiring connection`);
				else lines.push(`${time} info  GET /orders/${Math.floor(next() * 9000)} 200 ${Math.floor(next() * 90)}ms`);
			}
			write(dir, { "app.log": `${lines.join("\n")}\n` });
		},
		check: (_dir, answer) => says(answer, /pool/i, /\b(2|two)\b/i, /config|reload|deploy/i),
	},
	{
		id: "feature",
		prompt:
			"Add an optional last parameter `limit` to `fuzzyFilter` in src/fuzzy.ts: at most that many results are returned, the best ones first. Without it nothing changes. `npm test` must still pass.",
		setup(dir) {
			write(dir, {
				"package.json": { type: "module", scripts: { test: "node --test test/fuzzy.test.ts" } },
				"src/fuzzy.ts": git(REPO, "show", `${SOURCES}:packages/tui/src/fuzzy.ts`),
				"test/fuzzy.test.ts": git(REPO, "show", `${SOURCES}:packages/tui/test/fuzzy.test.ts`),
			});
		},
		check(dir) {
			write(dir, { "check.ts": FUZZY_CHECK });
			return passes(dir, "check.ts") && passes(dir, "--test", "test/fuzzy.test.ts");
		},
	},
	{
		id: "docs",
		prompt:
			"Read ./manual.md in full. Which setting hides the startup listing, and which one turns automatic compaction off? Give the exact names and their default values.",
		setup: (dir) =>
			write(dir, { "manual.md": git(REPO, "show", `${SOURCES}:packages/coding-agent/docs/settings.md`) }),
		check: (_dir, answer) => says(answer, /quietStartup/, /compaction\.enabled|compaction/, /false/, /true/),
	},
	{
		id: "page",
		// Needs the network. The page belongs to a release, so it stays the same.
		prompt:
			"Run `curl -s https://nodejs.org/docs/v22.0.0/api/path.html`. What changed in `path.format()` in v19.0.0, and in which version was `path.toNamespacedPath()` added?",
		setup: (dir) => write(dir, { "README.md": "# Notes\n" }),
		check: (_dir, answer) => says(answer, /dot/, /ext/, /9\.0\.0/),
	},
];
