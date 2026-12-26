import assert from "node:assert/strict";
import { test } from "node:test";
import { applySuggestion, findToken, rank } from "../src/renderer/lib/completion.ts";
import { splitSkills } from "../src/shared/skills.ts";

test("finds the token under the caret", () => {
	assert.equal(findToken("/mod", 4)?.kind, "command");
	assert.equal(findToken("see /tmp", 8), undefined);
	assert.equal(findToken("me@host", 7), undefined);
	assert.deepEqual(findToken("fix @src/a now", 10), { kind: "file", query: "src/a", start: 4, end: 10 });
});

test("replaces only the token", () => {
	const token = findToken("fix @su now", 7)!;
	const changed = applySuggestion("fix @su now", token, { id: "", label: "", insert: "@sum.js " });
	assert.deepEqual(changed, { text: "fix @sum.js now", caret: 12 });
});

test("ranks a name that starts with the query first", () => {
	assert.deepEqual(rank(["lib/resume.ts", "src/x.ts", "sum.js"], "sum", String), ["sum.js", "lib/resume.ts"]);
});

test("takes skill blocks off a message", () => {
	const block = '<skill name="tdd" location="C:\\s\\SKILL.md">\nbody\n\nmore\n</skill>';
	assert.deepEqual(splitSkills(`${block}\n\nhello`), { skills: ["tdd"], text: "hello" });
	assert.deepEqual(splitSkills("hello"), { skills: [], text: "hello" });
});
