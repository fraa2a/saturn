// Builds the engine with esbuild and the page with Vite into dist. The shell around them is Rust, built by Tauri.
// Usage: node scripts/build.mjs [--packaged]   (after `npm run build` at the repository root)
// With --packaged the engine looks for the agent beside itself instead of in this repository.
import { existsSync, readFileSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { build as buildPage } from "vite";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const agent = resolve(root, "../../packages/coding-agent/dist/bundle");
const { version } = JSON.parse(readFileSync(resolve(agent, "../../package.json"), "utf8")).piConfig;

export async function buildEngine({ packaged = false } = {}) {
	if (!existsSync(resolve(agent, "rpc-entry.js")))
		throw new Error("Run `npm run build` at the repository root first.");
	const runtime = packaged ? "../saturn/node_modules/saturn-agent/dist/bundle" : pathToFileURL(agent).href;
	await build({
		absWorkingDir: root,
		bundle: true,
		platform: "node",
		target: "node22",
		format: "esm",
		logLevel: "warning",
		entryPoints: ["src/engine/engine.ts"],
		outfile: "dist/engine/engine.js",
		define: { SATURN_RUNTIME: JSON.stringify(runtime), APP_VERSION: JSON.stringify(version) },
		plugins: [
			{
				// The agent's bundle stays one copy, shared with the agent processes.
				name: "saturn-runtime",
				setup: ({ onResolve }) =>
					onResolve({ filter: /^@earendil-works\/pi-coding-agent$/ }, () => ({
						path: `${runtime}/index.js`,
						external: true,
					})),
			},
		],
	});
}

export async function buildAll(options) {
	rmSync(resolve(root, "dist"), { recursive: true, force: true });
	await Promise.all([buildEngine(options), buildPage({ configFile: resolve(root, "vite.config.ts") })]);
}

if (process.argv[1] === fileURLToPath(import.meta.url))
	await buildAll({ packaged: process.argv.includes("--packaged") });
