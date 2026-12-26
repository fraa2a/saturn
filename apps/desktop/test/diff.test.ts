import assert from "node:assert/strict";
import { test } from "node:test";
import { parseDiff } from "../src/engine/diff.ts";

test("counts changed lines that look like file headers", () => {
	const [file] = parseDiff(
		[
			"diff --git a/q.sql b/q.sql",
			"--- a/q.sql",
			"+++ b/q.sql",
			"@@ -1,2 +1,2 @@",
			"--- old note",
			"+++ new note",
			" x",
		].join("\n"),
	);
	assert.deepEqual([file?.path, file?.additions, file?.deletions], ["q.sql", 1, 1]);
});

test("names files with spaces, renames and binaries", () => {
	const files = parseDiff(
		[
			"diff --git a/a b.txt b/a b.txt\ndeleted file mode 100644\n--- a/a b.txt\t\n+++ /dev/null\n@@ -1 +0,0 @@\n-x",
			"diff --git a/old.ts b/new.ts\nsimilarity index 100%\nrename from old.ts\nrename to new.ts",
			"diff --git a/i.png b/i.png\nnew file mode 100644\nBinary files /dev/null and b/i.png differ",
		].join("\n"),
	);
	assert.deepEqual(
		files.map(({ path, status }) => [path, status]),
		[
			["a b.txt", "deleted"],
			["new.ts", "renamed"],
			["i.png", "added"],
		],
	);
});
