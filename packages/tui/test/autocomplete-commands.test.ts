import assert from "node:assert";
import { describe, it } from "node:test";
import { CombinedAutocompleteProvider } from "../src/autocomplete.ts";

describe("CombinedAutocompleteProvider slash commands", () => {
	it("completes commands after leading whitespace and preserves it", async () => {
		const provider = new CombinedAutocompleteProvider([{ name: "model" }], process.cwd());
		for (const [line, expected] of [
			[" /", " /model "],
			["  /mod", "  /model "],
			["\t/mod", "\t/model "],
		] as const) {
			const result = await provider.getSuggestions([line], 0, line.length, {
				signal: new AbortController().signal,
			});
			assert.ok(result);
			assert.equal(result.prefix, line.trimStart());
			assert.deepStrictEqual(
				result.items.map((item) => item.value),
				["model"],
			);
			const applied = provider.applyCompletion([line], 0, line.length, result.items[0]!, result.prefix);
			assert.equal(applied.lines[0], expected);
			assert.equal(applied.cursorCol, expected.length);
		}
	});

	it("completes command arguments after leading whitespace", async () => {
		const provider = new CombinedAutocompleteProvider(
			[
				{
					name: "model",
					getArgumentCompletions: (prefix: string) => {
						assert.equal(prefix, "son");
						return [{ value: "sonnet", label: "sonnet" }];
					},
				},
			],
			process.cwd(),
		);
		const line = "  /model son";
		const result = await provider.getSuggestions([line], 0, line.length, {
			signal: new AbortController().signal,
		});
		assert.ok(result);
		assert.equal(result.prefix, "son");
		const applied = provider.applyCompletion([line], 0, line.length, result.items[0]!, result.prefix);
		assert.equal(applied.lines[0], "  /model sonnet");
	});
});

describe("CombinedAutocompleteProvider $ items", () => {
	const provider = new CombinedAutocompleteProvider([{ name: "model" }], process.cwd(), null, [
		{ value: "deep-research", label: "deep-research" },
		{ value: "brainstorm", label: "brainstorm" },
	]);

	async function suggest(line: string, cursorLine = 0) {
		const lines = cursorLine === 0 ? [line] : ["first", line];
		return provider.getSuggestions(lines, cursorLine, line.length, { signal: new AbortController().signal });
	}

	it("lists and completes them at the start of a message", async () => {
		const all = await suggest("$");
		assert.deepStrictEqual(
			all?.items.map((item) => item.value),
			["deep-research", "brainstorm"],
		);
		const result = await suggest("$deep");
		assert.ok(result);
		const applied = provider.applyCompletion(["$deep"], 0, 5, result.items[0]!, result.prefix);
		assert.equal(applied.lines[0], "$deep-research ");
		assert.equal(applied.cursorCol, 15);
	});

	it("completes them in a row and at the end of a message", async () => {
		for (const line of ["$brainstorm $deep", "look into it $deep", "look into it $brainstorm $deep"]) {
			const result = await suggest(line);
			assert.ok(result, line);
			const applied = provider.applyCompletion([line], 0, line.length, result.items[0]!, result.prefix);
			assert.equal(applied.lines[0], `${line.slice(0, -"$deep".length)}$deep-research `);
		}
		assert.ok(await suggest("$deep", 1));
	});

	it("leaves other $ text alone", async () => {
		for (const line of ["$HOME", "$5", "$(date", "echo $search", "!echo $"]) {
			assert.equal(await suggest(line), null, line);
		}
		const signal = new AbortController().signal;
		assert.equal(await provider.getSuggestions(["use $deep today"], 0, 9, { signal }), null);
	});

	it("keeps skills out of the slash menu", async () => {
		const result = await suggest("/");
		assert.deepStrictEqual(
			result?.items.map((item) => item.value),
			["model"],
		);
	});
});
