import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { APP_DISPLAY_NAME, APP_NAME, getAgentDir } from "../../src/config.ts";
import { DefaultPackageManager } from "../../src/core/package-manager.ts";
import { exportPiEnv } from "../../src/core/pi-env.ts";
import { projectConfigPath } from "../../src/core/project-config.ts";
import { SettingsManager } from "../../src/core/settings-manager.ts";
import { hasTrustRequiringProjectResources } from "../../src/core/trust-manager.ts";

let root: string;
let cwd: string;
let agentDir: string;

function write(path: string, content: string): void {
	mkdirSync(dirname(join(cwd, path)), { recursive: true });
	writeFileSync(join(cwd, path), content);
}

beforeEach(() => {
	root = realpathSync(mkdtempSync(join(tmpdir(), "saturn-compat-")));
	cwd = join(root, "project");
	agentDir = join(root, "agent");
	mkdirSync(cwd);
	mkdirSync(agentDir);
});

afterEach(() => {
	vi.unstubAllEnvs();
	rmSync(root, { recursive: true, force: true });
});

it("is Saturn", () => {
	expect([APP_NAME, APP_DISPLAY_NAME]).toEqual(["saturn", "Saturn"]);
});

describe("Pi's variables", () => {
	it("point at Saturn's folders and replace inherited ones", () => {
		vi.stubEnv("SATURN_CODING_AGENT_DIR", agentDir);
		vi.stubEnv("SATURN_CODING_AGENT_SESSION_DIR", undefined);
		vi.stubEnv("PI_CODING_AGENT_DIR", join(root, "pi-home"));
		vi.stubEnv("PI_CODING_AGENT_SESSION_DIR", join(root, "pi-sessions"));
		exportPiEnv();
		expect(getAgentDir()).toBe(agentDir);
		expect(process.env.PI_CODING_AGENT_DIR).toBe(agentDir);
		expect(process.env.PI_CODING_AGENT_SESSION_DIR).toBeUndefined();
	});
});

describe("project folder", () => {
	it("loads settings and resources of .pi, and asks for trust", async () => {
		write(".pi/settings.json", '{"theme":"light"}');
		write(".pi/extensions/hello.ts", "export default () => {};");
		expect(hasTrustRequiringProjectResources(cwd)).toBe(true);

		const settingsManager = SettingsManager.create(cwd, agentDir, { projectTrusted: true });
		expect(settingsManager.getProjectSettings().theme).toBe("light");
		const resolved = await new DefaultPackageManager({ cwd, agentDir, settingsManager }).resolve();
		expect(resolved.extensions.map((extension) => extension.path)).toContain(join(cwd, ".pi/extensions/hello.ts"));
	});

	it("loads nothing of .pi without trust", async () => {
		write(".pi/settings.json", '{"theme":"light"}');
		write(".pi/extensions/hello.ts", "export default () => {};");
		const settingsManager = SettingsManager.create(cwd, agentDir, { projectTrusted: false });
		expect(settingsManager.getProjectSettings().theme).toBeUndefined();
		const resolved = await new DefaultPackageManager({ cwd, agentDir, settingsManager }).resolve();
		expect(resolved.extensions.filter((extension) => extension.path.startsWith(cwd))).toEqual([]);
	});

	it("prefers .saturn entry by entry", () => {
		write(".pi/settings.json", "{}");
		write(".pi/skills/a/SKILL.md", "");
		write(".saturn/settings.json", "{}");
		expect(projectConfigPath(cwd, "settings.json")).toBe(join(cwd, ".saturn", "settings.json"));
		expect(projectConfigPath(cwd, "skills")).toBe(join(cwd, ".pi", "skills"));
		expect(projectConfigPath(cwd, "mcp.json")).toBe(join(cwd, ".saturn", "mcp.json"));
	});

	it("does not take Pi's home for a project folder", () => {
		vi.stubEnv("HOME", cwd);
		vi.stubEnv("USERPROFILE", cwd);
		expect(homedir()).toBe(cwd);
		write(".pi/settings.json", "{}");
		expect(projectConfigPath(cwd, "settings.json")).toBe(join(cwd, ".saturn", "settings.json"));
	});
});
