// Copies a Pi home (~/.pi/agent) into Saturn's. Only reads Pi's files, and keeps every file Saturn already has.
import { type Dirent, existsSync, constants as fsConstants, readdirSync, readFileSync, statSync } from "node:fs";
import { chmod, copyFile, lstat, mkdir, readdir, realpath, symlink, utimes } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { isLocalPath, isPathWithin, pathsEqual, resolvePath } from "../utils/paths.ts";
import { stripBom } from "../utils/text.ts";
import { FileSettingsStorage } from "./settings-manager.ts";

export type PiImportGroupId =
	| "settings"
	| "models"
	| "keybindings"
	| "themes"
	| "prompts"
	| "skills"
	| "extensions"
	| "mcp"
	| "sessions"
	| "credentials";

export interface PiImportGroup {
	id: PiImportGroupId;
	label: string;
	description: string;
	/** Selected unless the user changes it. */
	selected: boolean;
}

export interface PiImportResult {
	/** Number of files copied, without the settings file. */
	copied: number;
	/** Whether settings were added to Saturn's settings.json. */
	settingsChanged: boolean;
	/** Files, folders and settings Saturn already had, which stay as they are. */
	kept: string[];
	failed: Array<{ path: string; reason: string }>;
	/** Files and folders of no group, usually the configuration of an extension. Never copied: they may hold secrets. */
	unknown: string[];
}

interface GroupDefinition extends PiImportGroup {
	entries: string[];
	/** Settings that belong to this group and not to "Settings". */
	settings?: string[];
}

const GROUPS: GroupDefinition[] = [
	{
		id: "settings",
		label: "Settings",
		description: "Default model, theme, tools and other preferences.",
		selected: true,
		entries: [],
	},
	{
		id: "models",
		label: "Model configuration",
		description: "models.json. Includes any API keys you wrote in it.",
		selected: true,
		entries: ["models.json"],
	},
	{
		id: "keybindings",
		label: "Keybindings",
		description: "keybindings.json.",
		selected: true,
		entries: ["keybindings.json"],
	},
	{
		id: "themes",
		label: "Themes",
		description: "Your themes.",
		selected: true,
		entries: ["themes"],
		settings: ["themes"],
	},
	{
		id: "prompts",
		label: "Prompts and global instructions",
		description: "Prompt templates, SYSTEM.md, APPEND_SYSTEM.md, AGENTS.md and CLAUDE.md.",
		selected: true,
		entries: ["prompts", "SYSTEM.md", "APPEND_SYSTEM.md", "AGENTS.override.md", "AGENTS.md", "CLAUDE.md"],
		settings: ["prompts"],
	},
	{
		id: "skills",
		label: "Skills",
		description: "Your skills.",
		selected: true,
		entries: ["skills"],
		settings: ["skills"],
	},
	{
		id: "extensions",
		label: "Extensions and packages",
		description: "Your extensions and the packages installed from npm and git.",
		selected: true,
		entries: ["extensions", "npm", "git"],
		settings: ["extensions", "packages"],
	},
	{
		id: "mcp",
		label: "MCP servers",
		description: "mcp.json. Includes any tokens you wrote in it, but not sign-ins.",
		selected: true,
		entries: ["mcp.json"],
	},
	{
		id: "sessions",
		label: "Sessions",
		description: "Past conversations, to resume them here. Can take a while when there are many.",
		selected: true,
		entries: ["sessions"],
	},
	{
		id: "credentials",
		label: "Credentials",
		description:
			"API keys and sign-ins of providers and MCP servers. Two apps sharing a sign-in can sign each other out when one renews it. Signing in again with /login is safer.",
		selected: false,
		entries: ["auth.json", "mcp-auth.json"],
	},
];

/** Settings that describe one Pi installation: its updates, its tracking identifiers, its session folder. */
const PI_ONLY_SETTINGS = [
	"apiKeys",
	"deviceId",
	"enableAnalytics",
	"lastChangelogVersion",
	"selfUpdateCommand",
	"sessionDir",
	"trackingId",
];

/** Managed by a package manager or git as a whole, so never merged into an existing folder. */
const WHOLE_FOLDERS = ["npm", "git"];

/** What Saturn writes by itself, also when it only prints its help. */
const GENERATED_ENTRIES = ["bin", "crashes.json", "mcp.log", "models-store.json", "tmp", "trust.json"];

/** Pi's managed installation and logs. */
const PI_INTERNAL_ENTRIES = ["install", "pi-debug.log"];

/** Any run creates auth.json as `{}`. */
const EMPTY_JSON_SIZE = 2;

/** Pi's default agent directory. */
export function getPiAgentDir(): string {
	return join(homedir(), ".pi", "agent");
}

/** True when `agentDir` holds nothing the user configured, signed in to or said. */
export function isAgentDirUnused(agentDir: string): boolean {
	if (!existsSync(agentDir)) return true;
	return readdirSync(agentDir).every(
		(entry) => GENERATED_ENTRIES.includes(entry) || (entry === "auth.json" && isEmptyJsonFile(join(agentDir, entry))),
	);
}

function isEmptyJsonFile(path: string): boolean {
	return existsSync(path) && statSync(path).size <= EMPTY_JSON_SIZE;
}

/** The groups that have something to import from `piDir`. */
export function findPiImportGroups(piDir: string): PiImportGroup[] {
	const settings = existsSync(join(piDir, "settings.json"));
	return GROUPS.filter(
		(group) => (group.id === "settings" && settings) || group.entries.some((entry) => existsSync(join(piDir, entry))),
	);
}

/** Copy the selected groups from `piDir` to `agentDir`. Failures are collected, not thrown. */
export async function importPiHome(
	piDir: string,
	agentDir: string,
	selected: ReadonlySet<PiImportGroupId>,
): Promise<PiImportResult> {
	const result: PiImportResult = {
		copied: 0,
		settingsChanged: false,
		kept: [],
		failed: [],
		unknown: findUnknownEntries(piDir),
	};
	const copy: CopyContext = { piDir, agentDir, realPiDir: await realpath(piDir), result };
	for (const group of GROUPS) {
		if (!selected.has(group.id)) continue;
		for (const entry of group.entries) {
			if (!existsSync(join(piDir, entry))) continue;
			if (WHOLE_FOLDERS.includes(entry) && existsSync(join(agentDir, entry))) result.kept.push(entry);
			else await copyEntry(copy, entry);
		}
	}
	importSettings(copy, selected);
	return result;
}

function findUnknownEntries(piDir: string): string[] {
	const known = [
		"settings.json",
		...PI_INTERNAL_ENTRIES,
		...GENERATED_ENTRIES,
		...GROUPS.flatMap((group) => group.entries),
	];
	return readdirSync(piDir).filter((entry) => !known.includes(entry) && !entry.endsWith(".lock"));
}

interface CopyContext {
	piDir: string;
	agentDir: string;
	realPiDir: string;
	result: PiImportResult;
}

async function copyEntry(copy: CopyContext, path: string): Promise<void> {
	const source = join(copy.piDir, path);
	const target = join(copy.agentDir, path);
	try {
		const stats = await lstat(source);
		if (stats.isSymbolicLink()) {
			await copyLink(copy, source, target);
		} else if (stats.isDirectory()) {
			await mkdir(target, { recursive: true });
			const entries: Dirent[] = await readdir(source, { withFileTypes: true });
			for (const entry of entries) await copyEntry(copy, join(path, entry.name));
			return;
		} else if (stats.isFile()) {
			await mkdir(dirname(target), { recursive: true });
			const replaceEmpty = path === "auth.json" && isEmptyJsonFile(target);
			await copyFile(source, target, replaceEmpty ? 0 : fsConstants.COPYFILE_EXCL);
			await utimes(target, stats.atime, stats.mtime);
			if (path === "auth.json" || path === "mcp-auth.json") await chmod(target, 0o600);
		} else {
			return;
		}
		copy.result.copied++;
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		if (code === "EEXIST") copy.result.kept.push(path);
		else copy.result.failed.push({ path, reason: code ?? "unknown error" });
	}
}

/** Recreate a link: to the copy when it points inside Pi's home, else to the same place. */
async function copyLink(copy: CopyContext, source: string, target: string): Promise<void> {
	const destination = await realpath(source);
	const inside = isPathWithin(copy.realPiDir, destination);
	const linked = inside ? join(copy.agentDir, relative(copy.realPiDir, destination)) : destination;
	const directory = (await lstat(destination)).isDirectory();
	await mkdir(dirname(target), { recursive: true });
	// Windows creates junctions without special rights, but not links to files.
	if (process.platform === "win32" && !directory) await copyFile(destination, target, fsConstants.COPYFILE_EXCL);
	else await symlink(linked, target, directory ? "junction" : "file");
}

/** Add Pi's settings that Saturn has not set. Lists of resources are joined. */
function importSettings(copy: CopyContext, selected: ReadonlySet<PiImportGroupId>): void {
	const path = join(copy.piDir, "settings.json");
	if (!existsSync(path)) return;
	const { result } = copy;
	const listOwners = new Map(
		GROUPS.flatMap((group) => (group.settings ?? []).map((name) => [name, group.id] as const)),
	);
	try {
		const piSettings = parseSettings(readFileSync(path, "utf8"));
		new FileSettingsStorage(copy.agentDir, copy.agentDir).withLock("global", (current) => {
			const settings = current === undefined ? {} : parseSettings(current);
			for (const [name, value] of Object.entries(piSettings)) {
				const owner = listOwners.get(name);
				if (PI_ONLY_SETTINGS.includes(name) || !selected.has(owner ?? "settings")) continue;
				const own = settings[name];
				if (owner && Array.isArray(value) && (own === undefined || Array.isArray(own))) {
					const list = own ?? [];
					const known = new Set(list.map(sourceOf));
					const added = value
						.map((entry) => rebaseEntry(entry, copy.piDir, copy.agentDir))
						.filter((entry) => !known.has(sourceOf(entry)));
					if (added.length === 0) continue;
					settings[name] = [...list, ...added];
				} else if (own === undefined) {
					// A quiet Pi hides its long resource listing. Saturn's "header" does that too and keeps the logo.
					settings[name] = name === "quietStartup" && value === true ? "header" : value;
				} else {
					result.kept.push(`setting ${name}`);
					continue;
				}
				result.settingsChanged = true;
			}
			return result.settingsChanged ? JSON.stringify(settings, null, 2) : undefined;
		});
	} catch (error) {
		result.settingsChanged = false;
		result.failed.push({
			path: "settings.json",
			reason:
				error instanceof InvalidSettingsError
					? error.message
					: ((error as NodeJS.ErrnoException).code ?? "unknown error"),
		});
	}
}

class InvalidSettingsError extends Error {}

/** Parse a settings file. The error never quotes the file, which JSON.parse's does. */
function parseSettings(text: string): Record<string, unknown> {
	let parsed: unknown;
	try {
		parsed = JSON.parse(stripBom(text));
	} catch {
		throw new InvalidSettingsError("not valid JSON");
	}
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		throw new InvalidSettingsError("not a JSON object");
	}
	return parsed as Record<string, unknown>;
}

/** The path or package source of an entry of a resource list: the entry, or its `source` when it has filters. */
function sourceOf(entry: unknown): unknown {
	return typeof entry === "object" && entry !== null && "source" in entry ? entry.source : entry;
}

/** Make a local path of a resource list mean the same from Saturn's home, and point into it where files were copied. */
function rebaseEntry(entry: unknown, piDir: string, agentDir: string): unknown {
	const source = sourceOf(entry);
	if (typeof source !== "string" || /^[!+-]|\*/.test(source) || !isLocalPath(source)) return entry;
	const path = resolvePath(source, piDir, { trim: true });
	const inPiDir = relative(piDir, path);
	const topFolder = inPiDir.split(sep)[0];
	const copied = GROUPS.some((group) => group.entries.includes(topFolder));
	let rebased = source;
	if (isAbsolute(inPiDir) || topFolder === ".." || !copied) {
		if (!pathsEqual(resolvePath(source, agentDir, { trim: true }), path)) rebased = path;
	} else if (!pathsEqual(resolve(agentDir, source), join(agentDir, inPiDir))) {
		rebased = inPiDir.split(sep).join("/");
	}
	return typeof entry === "string" ? rebased : { ...(entry as object), source: rebased };
}
