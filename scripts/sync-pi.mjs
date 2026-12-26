#!/usr/bin/env node
// Starts an update of Saturn to a release of Pi: a branch from origin/main with Pi's release merged in, the files that
// are always Saturn's kept, and the conflicts left to decide listed. docs/saturn/upstream.md has the steps after it.
//
// Usage: node scripts/sync-pi.mjs [version]   (without a version, Pi's newest release)

import { execFileSync, spawnSync } from "node:child_process";

const PI = "https://github.com/earendil-works/pi.git";
// Replaced as a whole, so changes that Pi makes to them never matter.
const SATURN_FILES = ["README.md", "CONTRIBUTING.md", "SECURITY.md", ".github/ISSUE_TEMPLATE"];

const version = process.argv[2] ?? (await newestRelease());
if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error("Usage: node scripts/sync-pi.mjs [version, such as 1.12.0]");
if (git("status", "--porcelain", "--untracked-files=no")) throw new Error("Commit your changes first.");

const release = `refs/upstream/v${version}`;
const branch = `chore/pi-${version}`;
// Without tags: Pi's would mix with Saturn's.
git("fetch", "--no-tags", PI, `refs/tags/v${version}:${release}`);
git("fetch", "--no-tags", "origin", "main");
git("switch", "--no-track", "-c", branch, "origin/main");

const merge = spawnSync("git", ["merge", "--no-ff", "--no-commit", release], { encoding: "utf8" });
// Exit code 1 is a merge with conflicts. Anything else did not start one.
if (merge.status !== 0 && merge.status !== 1) throw new Error(merge.stderr);

for (const file of changed("--diff-filter=ACDMRU", ...SATURN_FILES)) {
	const isSaturns = spawnSync("git", ["cat-file", "-e", `HEAD:${file}`]).status === 0;
	if (isSaturns) git("checkout", "HEAD", "--", file);
	else git("rm", "--quiet", "--force", "--", file);
}
if (changed("--diff-filter=U", "package-lock.json").length > 0) {
	git("checkout", "--theirs", "--", "package-lock.json");
	git("add", "package-lock.json");
}

console.log(`${branch} holds Pi ${version}, not committed yet.`);
list("Conflicts to decide", changed("--diff-filter=U"));
list("New workflows of Pi, to disable once they are on main", changed("--diff-filter=A", ".github/workflows"));
console.log("\nContinue with docs/saturn/upstream.md, from step 2.");

function git(...args) {
	return execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).trim();
}

/** Paths that differ from HEAD, in the merge under way. */
function changed(filter, ...paths) {
	const output = git("diff", "--name-only", "--no-renames", "-z", filter, "HEAD", "--", ...paths);
	return [...new Set(output.split("\0").filter(Boolean))];
}

function list(title, files) {
	if (files.length > 0) console.log(`\n${title}:\n${files.map((file) => `  ${file}`).join("\n")}`);
}

async function newestRelease() {
	const response = await fetch("https://api.github.com/repos/earendil-works/pi/releases/latest");
	if (!response.ok) throw new Error(`GitHub did not answer with Pi's newest release (${response.status}).`);
	return (await response.json()).tag_name.replace(/^v/, "");
}
