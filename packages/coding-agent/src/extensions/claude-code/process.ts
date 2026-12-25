// Finds the official `claude` binary on PATH and spawns it with Windows-safe process-tree cleanup.

import { type ChildProcess, spawnSync } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { delimiter, join } from "node:path";
import type { Readable, Writable } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import type { SpawnedProcess, SpawnOptions } from "@anthropic-ai/claude-agent-sdk";
import { spawnProcess } from "../../utils/child-process.ts";

const COMMAND = "claude";
const STDERR_CLOSE_GRACE_MS = 250;

const children = new Set<ChildProcess>();
let exitHookInstalled = false;

function killTree(child: ChildProcess): void {
	if (child.pid === undefined || child.exitCode !== null) return;
	// On Windows `kill` ends only the launcher process, leaving child processes behind.
	if (process.platform === "win32") {
		const taskkill = join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe");
		spawnSync(taskkill, ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
	} else {
		child.kill("SIGKILL");
	}
}

function installExitHook(): void {
	if (exitHookInstalled) return;
	exitHookInstalled = true;
	process.on("exit", () => {
		for (const child of children) killTree(child);
	});
}

function isRunnableFile(filePath: string): boolean {
	try {
		const stat = statSync(filePath);
		if (!stat.isFile()) return false;
		if (process.platform !== "win32") accessSync(filePath, constants.X_OK);
		return true;
	} catch {
		return false;
	}
}

function readEnvValue(env: NodeJS.ProcessEnv, name: string): string | undefined {
	if (env[name] !== undefined) return env[name];
	if (process.platform !== "win32") return undefined;
	const lower = name.toLowerCase();
	for (const [key, value] of Object.entries(env)) {
		if (key.toLowerCase() === lower) return value;
	}
	return undefined;
}

/** Fast filesystem PATH scan for `claude` with zero subprocesses. */
export function findClaudeExecutable(env: NodeJS.ProcessEnv = process.env): string | undefined {
	const pathValue = readEnvValue(env, "PATH");
	if (!pathValue) return undefined;
	const dirs = pathValue
		.split(delimiter)
		.map((entry) => entry.trim().replace(/^"(.*)"$/u, "$1"))
		.filter(Boolean);

	const extensions =
		process.platform === "win32"
			? (readEnvValue(env, "PATHEXT") || ".COM;.EXE;.BAT;.CMD")
					.split(";")
					.map((ext) => ext.trim())
					.filter(Boolean)
			: [""];

	for (const dir of dirs) {
		if (process.platform === "win32") {
			for (const ext of extensions) {
				const candidate = join(dir, `${COMMAND}${ext}`);
				if (isRunnableFile(candidate)) return candidate;
			}
			const bare = join(dir, COMMAND);
			if (isRunnableFile(bare)) return bare;
		} else {
			const candidate = join(dir, COMMAND);
			if (isRunnableFile(candidate)) return candidate;
		}
	}
	return undefined;
}

export interface ClaudeProcessSpawnerHandle {
	spawn: (options: SpawnOptions) => SpawnedProcess;
	/** Waits briefly for all spawned children to close so session files flush and Windows cwd locks release. */
	waitForExit(timeoutMs?: number): Promise<void>;
	/** Immediately kills any spawned child that is still alive. */
	killAll(): void;
}

/**
 * Returns a `spawnClaudeCodeProcess` adapter for `@anthropic-ai/claude-agent-sdk`.
 * Uses Saturn's cross-platform spawner so `.cmd` shims and native binaries both run on Windows,
 * captures stderr, and kills the entire process tree when Saturn exits or the signal aborts.
 */
export function createClaudeProcessSpawner(onStderr?: (chunk: string) => void): ClaudeProcessSpawnerHandle {
	const spawnedChildren = new Set<ChildProcess>();
	const closePromises: Promise<void>[] = [];

	const spawn = (options: SpawnOptions): SpawnedProcess => {
		installExitHook();
		const child = spawnProcess(options.command, options.args, {
			cwd: options.cwd,
			env: options.env,
			stdio: ["pipe", "pipe", "pipe"],
			windowsHide: true,
		});
		children.add(child);
		spawnedChildren.add(child);
		closePromises.push(
			new Promise<void>((resolve) => {
				child.once("close", () => {
					children.delete(child);
					spawnedChildren.delete(child);
					resolve();
				});
			}),
		);
		child.stdin?.on("error", () => {});

		const decoder = new StringDecoder("utf8");
		let stderrClosed = false;
		let exited = false;
		let exitDelivered = false;
		let exitCode: number | null = null;
		let exitSignal: NodeJS.Signals | null = null;
		let stderrGraceTimer: ReturnType<typeof setTimeout> | undefined;

		const exitListeners = new Set<(code: number | null, signal: NodeJS.Signals | null) => void>();
		const onceExitListeners = new Set<(code: number | null, signal: NodeJS.Signals | null) => void>();

		const deliverExit = () => {
			if (exitDelivered) return;
			exitDelivered = true;
			if (stderrGraceTimer) clearTimeout(stderrGraceTimer);
			stderrGraceTimer = undefined;
			options.signal.removeEventListener("abort", onAbort);
			const remaining = decoder.end();
			if (remaining) onStderr?.(remaining);
			for (const listener of [...exitListeners]) listener(exitCode, exitSignal);
			for (const listener of [...onceExitListeners]) {
				onceExitListeners.delete(listener);
				listener(exitCode, exitSignal);
			}
		};

		if (child.stderr) {
			child.stderr.on("data", (chunk: Buffer) => {
				if (exitDelivered) return;
				const text = decoder.write(chunk);
				if (text) onStderr?.(text);
			});
			child.stderr.on("error", () => {});
			child.stderr.once("close", () => {
				stderrClosed = true;
				if (exited) deliverExit();
			});
		} else {
			stderrClosed = true;
		}

		child.once("exit", (code, signal) => {
			exited = true;
			exitCode = code;
			exitSignal = signal;
			if (stderrClosed) {
				deliverExit();
			} else {
				stderrGraceTimer = setTimeout(deliverExit, STDERR_CLOSE_GRACE_MS);
				stderrGraceTimer.unref();
			}
		});

		const onAbort = () => {
			killTree(child);
		};
		if (options.signal.aborted) {
			killTree(child);
		} else {
			options.signal.addEventListener("abort", onAbort, { once: true });
		}

		return {
			stdin: child.stdin as Writable,
			stdout: child.stdout as Readable,
			get killed() {
				return child.killed;
			},
			get exitCode() {
				return child.exitCode;
			},
			get signalCode() {
				return child.signalCode;
			},
			kill(signal: NodeJS.Signals): boolean {
				if (process.platform === "win32" && signal === "SIGKILL") {
					killTree(child);
					return true;
				}
				return child.kill(signal);
			},
			on(event, listener) {
				if (event === "exit") {
					exitListeners.add(listener as (code: number | null, signal: NodeJS.Signals | null) => void);
				} else {
					child.on("error", listener as (error: Error) => void);
				}
			},
			once(event, listener) {
				if (event === "exit") {
					onceExitListeners.add(listener as (code: number | null, signal: NodeJS.Signals | null) => void);
				} else {
					child.once("error", listener as (error: Error) => void);
				}
			},
			off(event, listener) {
				if (event === "exit") {
					exitListeners.delete(listener as (code: number | null, signal: NodeJS.Signals | null) => void);
					onceExitListeners.delete(listener as (code: number | null, signal: NodeJS.Signals | null) => void);
				} else {
					child.off("error", listener as (error: Error) => void);
				}
			},
		};
	};

	const killAll = () => {
		for (const child of [...spawnedChildren]) killTree(child);
	};

	const waitForExit = async (timeoutMs = 1_200): Promise<void> => {
		if (closePromises.length === 0) return;
		let timer: ReturnType<typeof setTimeout> | undefined;
		try {
			await Promise.race([
				Promise.all(closePromises),
				new Promise<void>((resolve) => {
					timer = setTimeout(() => {
						killAll();
						resolve();
					}, timeoutMs);
					timer.unref();
				}),
			]);
		} finally {
			if (timer) clearTimeout(timer);
		}
	};

	return { spawn, waitForExit, killAll };
}
