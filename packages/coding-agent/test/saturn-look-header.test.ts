import { resetCapabilitiesCache, setCapabilities, type TUI, visibleWidth } from "@earendil-works/pi-tui";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { SaturnHeader } from "../src/extensions/saturn-look/header.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";

const originalStdoutIsTTY = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");

function setStdoutIsTTY(value: boolean): void {
	Object.defineProperty(process.stdout, "isTTY", { configurable: true, value });
}

// Only what the header reads: the screen size, the render mode, the whole frame's height and requestRender.
function createTui(frameHeight = 10) {
	const requestRender = vi.fn();
	const tui = {
		terminal: { columns: 120, rows: 36 },
		mode: "regular",
		render: () => new Array<string>(frameHeight).fill(""),
		requestRender,
	} as unknown as TUI;
	return { tui, requestRender };
}

function createHeader(tui: TUI, expanded = false): SaturnHeader {
	return new SaturnHeader({ tui, keyHelp: () => "escape to interrupt\nctrl+d to exit", expanded });
}

const ANSI = /\x1b\[/;

describe("SaturnHeader", () => {
	beforeAll(() => {
		initTheme("saturn-dark", false);
	});

	beforeEach(() => {
		vi.useFakeTimers();
		setCapabilities({ images: null, trueColor: true, hyperlinks: false });
		setStdoutIsTTY(true);
		for (const name of ["NO_COLOR", "SATURN_REDUCED_MOTION", "AGENTMESH_SESSION", "AGENTMESH_TASK"]) {
			vi.stubEnv(name, "");
		}
	});

	afterEach(() => {
		vi.useRealTimers();
		resetCapabilitiesCache();
		if (originalStdoutIsTTY) Object.defineProperty(process.stdout, "isTTY", originalStdoutIsTTY);
		else Reflect.deleteProperty(process.stdout, "isTTY");
	});

	it("never draws a line wider than the terminal", () => {
		const { tui } = createTui();
		for (const expanded of [false, true]) {
			const header = createHeader(tui, expanded);
			for (let width = 1; width <= 140; width++) {
				for (const line of header.render(width)) expect(visibleWidth(line)).toBeLessThanOrEqual(width);
			}
			header.dispose();
		}
	});

	it("shrinks to a compact logo and then to the name", () => {
		const header = createHeader(createTui().tui);
		const large = header.render(120).length;
		const compact = header.render(46).length;
		expect(compact).toBeLessThan(large);
		expect(header.render(20)).toHaveLength(1);
		expect(header.render(20)[0]).toContain("Saturn");
		header.dispose();
	});

	it("turns the ring and then leaves no timer", () => {
		const { tui, requestRender } = createTui();
		const header = createHeader(tui);
		const first = header.render(120);
		vi.advanceTimersToNextTimer();
		expect(requestRender).toHaveBeenCalledTimes(1);
		expect(header.render(120)).not.toEqual(first);
		for (let i = 0; i < 100 && vi.getTimerCount() > 0; i++) {
			vi.advanceTimersToNextTimer();
			header.render(120);
		}
		expect(vi.getTimerCount()).toBe(0);
		const calls = requestRender.mock.calls.length;
		header.render(120);
		vi.advanceTimersByTime(1000);
		expect(requestRender).toHaveBeenCalledTimes(calls);
	});

	it("stops when disposed", () => {
		const header = createHeader(createTui().tui);
		header.render(120);
		expect(vi.getTimerCount()).toBe(1);
		header.dispose();
		expect(vi.getTimerCount()).toBe(0);
		header.render(120);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("stops once the header can scroll off the screen", () => {
		const { tui, requestRender } = createTui(50);
		const header = createHeader(tui);
		header.render(120);
		vi.advanceTimersToNextTimer();
		expect(requestRender).not.toHaveBeenCalled();
		expect(vi.getTimerCount()).toBe(0);
	});

	it("stays still for AgentMesh, reduced motion and without a TTY", () => {
		const cases: Array<() => void> = [
			() => vi.stubEnv("AGENTMESH_SESSION", "1"),
			() => vi.stubEnv("AGENTMESH_TASK", "1"),
			() => vi.stubEnv("SATURN_REDUCED_MOTION", "1"),
			() => setStdoutIsTTY(false),
		];
		for (const apply of cases) {
			apply();
			const header = createHeader(createTui().tui);
			expect(header.render(120).some((line) => ANSI.test(line))).toBe(true);
			expect(vi.getTimerCount()).toBe(0);
			vi.unstubAllEnvs();
			setStdoutIsTTY(true);
		}
	});

	it("draws without colours under NO_COLOR", () => {
		vi.stubEnv("NO_COLOR", "1");
		const lines = createHeader(createTui().tui).render(120);
		expect(lines.some((line) => ANSI.test(line))).toBe(false);
		expect(lines.join("")).toMatch(/[\u2801-\u28ff]/);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("leaves only text where the logo cannot be drawn", () => {
		vi.stubEnv("TERM", "dumb");
		const lines = createHeader(createTui().tui).render(120);
		expect(lines.join("")).not.toMatch(/[▀▄█]/);
		expect(lines[0]).toContain("Saturn");
		expect(vi.getTimerCount()).toBe(0);
	});
});
