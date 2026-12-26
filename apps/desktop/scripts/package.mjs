// Builds the Windows installer: the shell with Node, the engine and Saturn itself beside it.
// Usage: npm run package   (after `npm run build` at the repository root)
import { execFileSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { execNpmSync } from "../../../scripts/npm-command.mjs";
import { buildAll } from "./build.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repository = resolve(root, "../..");
const engine = join(root, "src-tauri/engine");
const tauri = createRequire(import.meta.url).resolve("@tauri-apps/cli/tauri.js");

await buildAll({ packaged: true });

rmSync(engine, { recursive: true, force: true });
mkdirSync(join(engine, "saturn"), { recursive: true });
cpSync(join(root, "dist/engine"), join(engine, "app"), { recursive: true });
copyFileSync(process.execPath, join(engine, "node.exe"));
const license = join(dirname(process.execPath), "LICENSE");
if (existsSync(license)) copyFileSync(license, join(engine, "LICENSE-NODE"));

const packed = mkdtempSync(join(tmpdir(), "saturn-desktop-"));
try {
	execNpmSync(["exec", "-c", `node scripts/pack-saturn.mjs "${packed}"`], { cwd: repository, stdio: "inherit" });
	const [tarball] = readdirSync(packed);
	// Without --cpu=none Claude's SDK brings a second copy of Claude Code, over 200 MB that Saturn does not use.
	const options = ["--cpu=none", "--ignore-scripts", "--no-audit", "--no-fund", "--no-save"];
	execNpmSync(["install", "--prefix", join(engine, "saturn"), ...options, join(packed, tarball)], {
		cwd: packed,
		stdio: "inherit",
	});
} finally {
	rmSync(packed, { recursive: true, force: true });
}

execFileSync(process.execPath, [tauri, "build", "--config", "src-tauri/tauri.package.json"], {
	cwd: root,
	stdio: "inherit",
});
