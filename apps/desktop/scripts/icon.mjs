// Makes src-tauri/icons/icon.ico from resources/icon.svg.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const tauri = createRequire(import.meta.url).resolve("@tauri-apps/cli/tauri.js");
// The command writes the icons of every platform.
const all = mkdtempSync(join(tmpdir(), "saturn-icons-"));
execFileSync(process.execPath, [tauri, "icon", join(root, "resources/icon.svg"), "--output", all], { cwd: root });
copyFileSync(join(all, "icon.ico"), join(root, "src-tauri/icons/icon.ico"));
rmSync(all, { recursive: true });
