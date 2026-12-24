import {
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findPiImportGroups, importPiHome, isAgentDirUnused, type PiImportGroupId } from "../../src/core/pi-import.ts";

let root: string;
let piDir: string;
let saturnDir: string;

function write(base: string, path: string, content: string): void {
	mkdirSync(dirname(join(base, path)), { recursive: true });
	writeFileSync(join(base, path), content);
}

function readJson(path: string): Record<string, unknown> {
	return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
}

/** Every file and link under `dir` with its content or type, and modification time. */
function snapshot(dir: string): string[] {
	return readdirSync(dir, { recursive: true, encoding: "utf8" })
		.sort()
		.map((path) => {
			const stats = lstatSync(join(dir, path));
			return `${path} ${stats.mtimeMs} ${stats.isFile() ? readFileSync(join(dir, path), "utf8") : "folder or link"}`;
		});
}

function defaultGroups(): Set<PiImportGroupId> {
	return new Set(
		findPiImportGroups(piDir)
			.filter((group) => group.selected)
			.map((group) => group.id),
	);
}

beforeEach(() => {
	root = realpathSync(mkdtempSync(join(tmpdir(), "saturn-import-")));
	piDir = join(root, ".pi", "agent");
	saturnDir = join(root, ".saturn", "agent");
	write(
		piDir,
		"settings.json",
		JSON.stringify({
			theme: "light",
			defaultModel: "a",
			trackingId: "pi-id",
			packages: ["npm:one", "../local-package", "./extensions/two.ts"],
		}),
	);
	write(piDir, "keybindings.json", '{"from":"pi"}');
	write(piDir, "extensions/hello.ts", "export default () => {};");
	write(piDir, "npm/node_modules/one/index.js", "one");
	write(piDir, "sessions/project/s.jsonl", "{}\n");
	write(piDir, "auth.json", '{"invented":"secret"}');
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("importPiHome", () => {
	it("copies the default groups without credentials and without changing Pi's files", async () => {
		write(piDir, "web-search.json", "{}");
		const before = snapshot(piDir);
		const result = await importPiHome(piDir, saturnDir, defaultGroups());

		expect(result.failed).toEqual([]);
		expect(result.unknown).toEqual(["web-search.json"]);
		expect(snapshot(piDir)).toEqual(before);
		expect(readFileSync(join(saturnDir, "sessions/project/s.jsonl"), "utf8")).toBe("{}\n");
		// Sessions are listed by modification time.
		expect(Math.round(statSync(join(saturnDir, "sessions/project/s.jsonl")).mtimeMs)).toBe(
			Math.round(statSync(join(piDir, "sessions/project/s.jsonl")).mtimeMs),
		);
		expect(existsSync(join(saturnDir, "npm/node_modules/one/index.js"))).toBe(true);
		expect(existsSync(join(saturnDir, "auth.json"))).toBe(false);
		const settings = readJson(join(saturnDir, "settings.json"));
		expect(settings.trackingId).toBeUndefined();
		expect(settings.packages).toEqual(["npm:one", join(root, ".pi", "local-package"), "./extensions/two.ts"]);
	});

	it("keeps every file and setting Saturn has, and names them", async () => {
		write(saturnDir, "settings.json", JSON.stringify({ theme: "dark", packages: ["npm:mine"] }));
		write(saturnDir, "keybindings.json", '{"from":"saturn"}');
		write(saturnDir, "npm/package.json", "{}");
		const result = await importPiHome(piDir, saturnDir, defaultGroups());

		expect(readFileSync(join(saturnDir, "keybindings.json"), "utf8")).toBe('{"from":"saturn"}');
		expect(existsSync(join(saturnDir, "npm/node_modules"))).toBe(false);
		expect(readJson(join(saturnDir, "settings.json"))).toMatchObject({ theme: "dark", defaultModel: "a" });
		expect(readJson(join(saturnDir, "settings.json")).packages).toContain("npm:mine");
		expect(result.kept).toEqual(expect.arrayContaining(["keybindings.json", "npm", "setting theme"]));
	});

	it("imports only what was selected", async () => {
		// Any earlier run leaves an empty auth.json.
		write(saturnDir, "auth.json", "{}");
		await importPiHome(piDir, saturnDir, new Set<PiImportGroupId>(["settings", "credentials"]));
		expect(readdirSync(saturnDir).sort()).toEqual(["auth.json", "settings.json"]);
		expect(readJson(join(saturnDir, "auth.json"))).toEqual({ invented: "secret" });
		expect(readJson(join(saturnDir, "settings.json"))).toEqual({ theme: "light", defaultModel: "a" });
	});

	it("never links a copy back into Pi's home", async () => {
		const outside = join(root, "dotfiles");
		mkdirSync(outside);
		mkdirSync(join(piDir, "skills/real"), { recursive: true });
		symlinkSync(join(piDir, "skills/real"), join(piDir, "skills/inside"), "junction");
		symlinkSync(outside, join(piDir, "skills/outside"), "junction");
		await importPiHome(piDir, saturnDir, defaultGroups());
		expect(realpathSync(join(saturnDir, "skills/inside"))).toBe(join(saturnDir, "skills/real"));
		expect(realpathSync(join(saturnDir, "skills/outside"))).toBe(outside);
	});

	it("reports broken settings without quoting them and imports the rest", async () => {
		write(piDir, "settings.json", '{"apiKeys": secret-value');
		const result = await importPiHome(piDir, saturnDir, defaultGroups());
		expect(result.failed).toEqual([{ path: "settings.json", reason: "not valid JSON" }]);
		expect(existsSync(join(saturnDir, "keybindings.json"))).toBe(true);
	});
});

it("offers the import only while Saturn's home is unused", () => {
	expect(isAgentDirUnused(saturnDir)).toBe(true);
	write(saturnDir, "models-store.json", "{}");
	write(saturnDir, "auth.json", "{}");
	expect(isAgentDirUnused(saturnDir)).toBe(true);
	write(saturnDir, "settings.json", "{}");
	expect(isAgentDirUnused(saturnDir)).toBe(false);
});
