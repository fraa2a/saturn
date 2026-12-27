/** A command and what it printed, in the colours it printed it. */

import type { ReactNode } from "react";
import { Icon } from "../Icon.tsx";
import { cn, field, mono } from "./surfaces.tsx";

type AnsiColor = 30 | 31 | 32 | 33 | 34 | 35 | 36 | 37 | 90 | 91 | 92 | 93 | 94 | 95 | 96 | 97;

type AnsiSegment = {
	text: string;
	color?: AnsiColor | undefined;
	bold: boolean;
	dim: boolean;
};

const ANSI_COLORS = new Set<AnsiColor>([30, 31, 32, 33, 34, 35, 36, 37, 90, 91, 92, 93, 94, 95, 96, 97]);

const findIntroducer = (line: string, start: number) => {
	for (let index = start; index < line.length; index += 1) {
		const code = line.charCodeAt(index);
		if (code === 0x1b || code === 0x9b || code === 0x9d) return index;
	}
	return -1;
};

const findCsiEnd = (line: string, start: number) => {
	for (let index = start; index < line.length; index += 1) {
		const code = line.charCodeAt(index);
		if (code >= 0x40 && code <= 0x7e) return index;
	}
	return line.length;
};

const findStringEnd = (line: string, start: number, bell: boolean) => {
	for (let index = start; index < line.length; index += 1) {
		if (bell && line[index] === "\u0007") return index + 1;
		if (line[index] === "\u001b" && line[index + 1] === "\\") {
			return index + 2;
		}
	}
	return line.length;
};

const applySgr = (value: string, state: Omit<AnsiSegment, "text">) => {
	const parts = value.split(";");
	for (let index = 0; index < parts.length; index += 1) {
		const part = parts[index];
		const code = part === "" ? 0 : Number(part);
		if (code === 38 || code === 48) {
			index += parts[index + 1] === "2" ? 4 : parts[index + 1] === "5" ? 2 : 1;
		} else if (code === 0) {
			state.color = undefined;
			state.bold = false;
			state.dim = false;
		} else if (code === 1) {
			state.bold = true;
		} else if (code === 2) {
			state.dim = true;
		} else if (code === 22) {
			state.bold = false;
			state.dim = false;
		} else if (code === 39) {
			state.color = undefined;
		} else if (ANSI_COLORS.has(code as AnsiColor)) {
			state.color = code as AnsiColor;
		}
	}
};

function parseAnsi(line: string): AnsiSegment[] {
	const state: Omit<AnsiSegment, "text"> = {
		color: undefined,
		bold: false,
		dim: false,
	};
	const segments: AnsiSegment[] = [];
	let index = 0;

	const append = (text: string) => {
		if (text === "") return;
		const previous = segments[segments.length - 1];
		if (previous && previous.color === state.color && previous.bold === state.bold && previous.dim === state.dim) {
			previous.text += text;
			return;
		}
		segments.push({ text, ...state });
	};

	while (index < line.length) {
		const next = findIntroducer(line, index);

		if (next === -1) {
			append(line.slice(index));
			break;
		}

		append(line.slice(index, next));
		const csi = line[next] === "\u009b" || line[next + 1] === "[";
		const osc = line[next] === "\u009d" || line[next + 1] === "]";

		if (csi) {
			const start = next + (line[next] === "\u001b" ? 2 : 1);
			const end = findCsiEnd(line, start);
			if (end === line.length) break;
			if (line[end] === "m") applySgr(line.slice(start, end), state);
			index = end + 1;
		} else if (osc) {
			index = findStringEnd(line, next + (line[next] === "\u001b" ? 2 : 1), true);
		} else if (line[next] === "\u001b" && ["P", "^", "_"].includes(line[next + 1] ?? "")) {
			index = findStringEnd(line, next + 2, false);
		} else {
			index =
				line[next] === "\u001b" && ["(", ")", "*", "+", "-", ".", "/"].includes(line[next + 1] ?? "")
					? next + 3
					: next + 2;
		}
	}

	return segments;
}

const COLOURS: Record<AnsiColor, string> = {
	30: "text-muted-foreground",
	31: "text-red-400",
	32: "text-emerald-400",
	33: "text-amber-400",
	34: "text-blue-400",
	35: "text-fuchsia-400",
	36: "text-cyan-300",
	37: "text-foreground/85",
	90: "text-muted-foreground",
	91: "text-red-400",
	92: "text-emerald-400",
	93: "text-amber-300",
	94: "text-blue-400",
	95: "text-fuchsia-400",
	96: "text-cyan-300",
	97: "text-foreground",
};

interface TerminalBlockProps {
	command: ReactNode;
	output: string;
	state: "running" | "done" | "failed";
	exitCode?: number;
}

export function TerminalBlock({ command, output, state, exitCode }: TerminalBlockProps) {
	return (
		<div
			data-slot="terminal-block"
			data-state={state}
			className={cn(field, "mt-1.5 overflow-hidden rounded-2xl font-mono text-[12.5px] leading-relaxed")}
		>
			<div className="flex items-start justify-between gap-3 px-3.5 pt-2.5 pb-2">
				<pre className="max-h-60 min-w-0 flex-1 select-text overflow-y-auto whitespace-pre-wrap wrap-anywhere">
					{command}
				</pre>
				<TerminalState state={state} exitCode={exitCode} />
			</div>
			{output.trim() && <TerminalOutput text={output} className="border-border/60 border-t" />}
		</div>
	);
}

function TerminalState({ state, exitCode }: Pick<TerminalBlockProps, "state" | "exitCode">) {
	if (state === "running") {
		return (
			<Icon
				name="spinner-earring"
				className="mt-0.5 size-3.5 animate-spin text-muted-foreground motion-reduce:animate-none"
			/>
		);
	}
	const hasFailed = state === "failed";
	return (
		<span className={cn(mono, "flex shrink-0 items-center gap-1", hasFailed ? "text-red-400" : "text-emerald-400")}>
			<Icon name={hasFailed ? "times" : "check"} className="size-3.5" />
			{exitCode !== undefined && `exit ${exitCode}`}
			{hasFailed && exitCode === undefined && "failed"}
		</span>
	);
}

export function TerminalOutput({ text, className }: { text: string; className?: string }) {
	return (
		<pre
			className={cn(
				"max-h-115 select-text overflow-auto whitespace-pre-wrap px-3.5 py-2.5 text-foreground/75 wrap-anywhere",
				className,
			)}
		>
			{parseAnsi(text.trimEnd()).map((segment, index) => (
				<span
					// biome-ignore lint/suspicious/noArrayIndexKey: stretches of colour have no other identity
					key={index}
					className={cn(
						segment.color !== undefined && COLOURS[segment.color],
						segment.bold && "font-bold",
						segment.dim && "opacity-60",
					)}
				>
					{segment.text}
				</span>
			))}
		</pre>
	);
}
