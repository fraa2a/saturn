// Finds, probes, and spawns the official `claude` CLI on PATH. Child processes end with Saturn on Windows too.

import { type ChildProcess, spawnSync } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { delimiter, join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { spawnProcess } from "../../utils/child-process.ts";

export type ClaudeAuthProbeResult =
	| { kind: "signed_in"; authMethod?: string; subscriptionType?: string }
	| { kind: "signed_out" }
	| { kind: "not_installed" }
	| { kind: "unknown"; reason: string };

export type ClaudeProcessExit = { kind: "missing" } | { kind: "exited"; code: number | null; stderr: string };

export interface ClaudeProcessHandlers {
	onLine(line: string): void;
	onExit(result: ClaudeProcessExit): void;
}

export interface ClaudeSpawnOptions {
	cwd?: string;
	env?: NodeJS.ProcessEnv;
}

export interface LaunchedClaudeProcess {
	writeLine(line: string): boolean;
	endInput(): void;
	stop(): void;
	killNow(): void;
}

const COMMAND = "claude";
const STOP_GRACE_MS = 1000;
const PROBE_TIMEOUT_MS = 5000;
const STDERR_LIMIT = 8192;
const STDOUT_PROBE_LIMIT = 16_384;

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

function startClaude(args: string[], options: ClaudeSpawnOptions = {}): ChildProcess {
	installExitHook();
	const child = spawnProcess(COMMAND, args, {
		cwd: options.cwd,
		env: options.env ?? process.env,
		stdio: ["pipe", "pipe", "pipe"],
		windowsHide: true,
	});
	children.add(child);
	child.once("close", () => children.delete(child));
	// Writing to a closing child pipe must not raise an unhandled error event.
	child.stdin?.on("error", () => {});
	return child;
}

/** Collects stderr up to a limit so a noisy child cannot grow memory unboundedly. */
function collectStderr(child: ChildProcess): () => string {
	const decoder = new StringDecoder("utf8");
	let stderr = "";
	child.stderr?.on("data", (chunk: Buffer) => {
		if (stderr.length < STDERR_LIMIT) stderr += decoder.write(chunk);
	});
	return () => stderr + decoder.end();
}

/** Spawns `claude <args>` for bidirectional line-delimited JSON over stdin/stdout. */
export function spawnClaude(
	args: string[],
	handlers: ClaudeProcessHandlers,
	options: ClaudeSpawnOptions = {},
): LaunchedClaudeProcess {
	const child = startClaude(args, options);
	const readStderr = collectStderr(child);
	const decoder = new StringDecoder("utf8");
	let pending = "";
	let finished = false;

	const emitLine = (line: string) => {
		const trimmed = line.endsWith("\r") ? line.slice(0, -1) : line;
		if (trimmed) handlers.onLine(trimmed);
	};

	child.stdout?.on("data", (chunk: Buffer) => {
		pending += decoder.write(chunk);
		let newline = pending.indexOf("\n");
		while (newline >= 0) {
			emitLine(pending.slice(0, newline));
			pending = pending.slice(newline + 1);
			newline = pending.indexOf("\n");
		}
	});

	const finish = (result: ClaudeProcessExit) => {
		if (finished) return;
		finished = true;
		pending += decoder.end();
		if (pending) emitLine(pending);
		handlers.onExit(result);
	};

	child.once("error", (error: NodeJS.ErrnoException) => {
		if (error.code === "ENOENT") finish({ kind: "missing" });
		else finish({ kind: "exited", code: null, stderr: error.message });
	});
	child.once("close", (code) => finish({ kind: "exited", code, stderr: readStderr() }));

	return {
		writeLine(line: string): boolean {
			if (finished || !child.stdin || child.stdin.destroyed || child.stdin.writableEnded) return false;
			try {
				child.stdin.write(line.endsWith("\n") ? line : `${line}\n`);
				return true;
			} catch {
				return false;
			}
		},
		endInput(): void {
			if (!child.stdin || child.stdin.destroyed || child.stdin.writableEnded) return;
			try {
				child.stdin.end();
			} catch {
				// Ignore write errors on an already closed pipe.
			}
		},
		stop(): void {
			this.endInput();
			if (child.exitCode !== null) return;
			const timer = setTimeout(() => killTree(child), STOP_GRACE_MS);
			timer.unref();
			child.once("close", () => clearTimeout(timer));
		},
		killNow(): void {
			this.endInput();
			killTree(child);
		},
	};
}

/** Parses stdout from `claude auth status --json` at the CLI trust boundary. */
export function parseAuthStatusOutput(stdout: string, code: number | null): ClaudeAuthProbeResult {
	const trimmed = stdout.trim();
	if (trimmed) {
		try {
			const parsed: unknown = JSON.parse(trimmed);
			if (typeof parsed === "object" && parsed !== null) {
				const record = parsed as Record<string, unknown>;
				if (record.loggedIn === true) {
					return {
						kind: "signed_in",
						...(typeof record.authMethod === "string" ? { authMethod: record.authMethod } : {}),
						...(typeof record.subscriptionType === "string" ? { subscriptionType: record.subscriptionType } : {}),
					};
				}
				if (record.loggedIn === false) return { kind: "signed_out" };
			}
		} catch {
			// Fall through to exit-code check when output is not valid JSON.
		}
	}
	if (code === 0) return { kind: "signed_in" };
	return { kind: "unknown", reason: `claude auth status exited with code ${code ?? "unknown"}` };
}

/** Checks Claude Code's sign-in status via `claude auth status --json` without reading credentials directly. */
export function probeClaudeAuth(
	options: { env?: NodeJS.ProcessEnv; signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<ClaudeAuthProbeResult> {
	const env = options.env ?? process.env;
	if (!findClaudeExecutable(env)) return Promise.resolve({ kind: "not_installed" });
	if (options.signal?.aborted) return Promise.resolve({ kind: "unknown", reason: "aborted" });

	return new Promise((resolve) => {
		const child = startClaude(["auth", "status", "--json"], { env });
		const decoder = new StringDecoder("utf8");
		let stdout = "";
		let settled = false;

		const settle = (result: ClaudeAuthProbeResult) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			options.signal?.removeEventListener("abort", onAbort);
			resolve(result);
		};

		const onAbort = () => {
			killTree(child);
			settle({ kind: "unknown", reason: "aborted" });
		};
		options.signal?.addEventListener("abort", onAbort, { once: true });

		const timer = setTimeout(() => {
			killTree(child);
			settle({ kind: "unknown", reason: "timed out" });
		}, options.timeoutMs ?? PROBE_TIMEOUT_MS);
		timer.unref();

		child.stdout?.on("data", (chunk: Buffer) => {
			if (stdout.length < STDOUT_PROBE_LIMIT) stdout += decoder.write(chunk);
		});
		child.stderr?.resume();
		child.stdin?.end();

		child.once("error", (error: NodeJS.ErrnoException) => {
			if (error.code === "ENOENT") settle({ kind: "not_installed" });
			else settle({ kind: "unknown", reason: error.message });
		});
		child.once("close", (code) => {
			stdout += decoder.end();
			settle(parseAuthStatusOutput(stdout, code));
		});
	});
}
