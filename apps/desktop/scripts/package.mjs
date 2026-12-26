// Builds the Windows installer: the shell with Node, the engine and Saturn itself beside it.
// Usage: npm run package   (after `npm run build` at the repository root)
// dist/release then holds what a release on GitHub needs: the installer and install.ps1, which downloads it.
import { execFileSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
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
	// It may not be redistributed: the installer downloads it (src-tauri/windows/setup.ps1).
	rmSync(join(engine, "saturn/node_modules/@anthropic-ai/claude-agent-sdk"), { recursive: true });
} finally {
	rmSync(packed, { recursive: true, force: true });
}

const { version } = JSON.parse(readFileSync(join(repository, "packages/coding-agent/package.json"), "utf8")).piConfig;
const config = ["--config", "src-tauri/tauri.package.json", "--config", JSON.stringify({ version })];
execFileSync(process.execPath, [tauri, "build", ...config], { cwd: root, stdio: "inherit" });

const installers = join(root, "src-tauri/target/release/bundle/nsis");
const release = join(root, "dist/release");
mkdirSync(release);
copyFileSync(join(installers, `Saturn_${version}_x64-setup.exe`), join(release, "Saturn-setup.exe"));
copyFileSync(join(root, "scripts/install.ps1"), join(release, "install.ps1"));
