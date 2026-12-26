#!/usr/bin/env node
// Packs the built coding agent as `saturn-agent`, one tarball that npm can install next to Pi.
//
// The bundle already holds Saturn's own workspace packages, so only what the bundle leaves external stays a dependency:
// with the full list npm would install Pi's published packages beside it. The name differs from Pi's package, because
// installing under the same name would replace the user's Pi.
//
// Install with `npm install -g --cpu=none <tarball>`: the SDK's optional platform packages each hold a complete copy of
// Claude Code (over 300 MB) that Saturn does not use, and npm ignores --omit=optional for global installs.
//
// Usage: node scripts/pack-saturn.mjs <output directory>   (after `npm run build` in packages/coding-agent)

import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { execNpmSync } from "./npm-command.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const packageDir = join(repoRoot, "packages", "coding-agent");
// Loaded from node_modules at run time: Claude's SDK may not be redistributed, Photon and QuickJS (codemode's VM) each
// hold a wasm file, and plugins are loaded through jiti and share its TypeBox.
const runtimePackages = [
	"@anthropic-ai/claude-agent-sdk",
	"@silvia-odwyer/photon-node",
	"jiti",
	"quickjs-wasi",
	"typebox",
];
const [outArgument] = process.argv.slice(2);
if (!outArgument) throw new Error("Usage: node scripts/pack-saturn.mjs <output directory>");
if (!existsSync(join(packageDir, "dist", "bundle", "cli.js"))) throw new Error("Build packages/coding-agent first.");

const source = JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8"));
const outDir = resolve(outArgument);
const stage = mkdtempSync(join(tmpdir(), "saturn-pack-"));
try {
	// Like npm, skip entries that match no file.
	for (const entry of source.files.filter((path) => existsSync(join(packageDir, path)))) {
		cpSync(join(packageDir, entry), join(stage, entry), { recursive: true, filter: (path) => !path.endsWith(".map") });
	}
	cpSync(join(repoRoot, "README.md"), join(stage, "README.md"));
	cpSync(join(repoRoot, "LICENSE"), join(stage, "LICENSE"));
	// The output filters are adapted from RTK, whose license asks to come along.
	cpSync(join(packageDir, "src/extensions/output-filters/LICENSE-RTK"), join(stage, "LICENSE-RTK"));
	const { scripts: _scripts, devDependencies: _dev, optionalDependencies: _optional, ...manifest } = source;
	const packed = {
		...manifest,
		name: "saturn-agent",
		version: source.piConfig.version,
		piConfig: { ...source.piConfig, piVersion: source.version },
		description: "Saturn, a coding agent for the terminal built on Pi",
		homepage: "https://github.com/fraa2a/saturn",
		repository: { type: "git", url: "git+https://github.com/fraa2a/saturn.git" },
		bugs: "https://github.com/fraa2a/saturn/issues",
		dependencies: Object.fromEntries(runtimePackages.map((name) => [name, source.dependencies[name]])),
	};
	writeFileSync(join(stage, "package.json"), `${JSON.stringify(packed, null, 2)}\n`);
	mkdirSync(outDir, { recursive: true });
	execNpmSync(["pack", "--ignore-scripts", "--pack-destination", outDir], { cwd: stage, stdio: "inherit" });
} finally {
	rmSync(stage, { recursive: true, force: true });
}
