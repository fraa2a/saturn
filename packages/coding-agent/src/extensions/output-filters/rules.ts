// Which output lines of which programs are noise.
//
// Adapted from the command filters of RTK (https://github.com/rtk-ai/rtk, `src/filters` and `src/cmds`), Copyright 2026
// RTK AI Labs, Apache License 2.0 (see LICENSE-RTK beside this file). Changed: only rules for progress, downloads,
// repeated steps and passing tests were kept. RTK's line caps, "ok" messages and rules that drop warnings or timings
// were left out, and several patterns were made narrower.

/** Lines matching `pattern` are removed and counted as `what` in the notice. */
export interface LineRule {
	what: string;
	pattern: RegExp;
}

export interface ProgramRule {
	/** Program names, each with the subcommands the rule is limited to when it has any. */
	programs: readonly string[];
	subcommands?: RegExp;
	lines: readonly LineRule[];
	/** Whether the output is `path:line:text` rows, which are cut when long and grouped by file. */
	isSearch?: boolean;
}

const download = (pattern: RegExp): LineRule => ({ what: "download lines", pattern });
const step = (pattern: RegExp): LineRule => ({ what: "routine step lines", pattern });
/** Passing tests that took under 100 ms; slower ones stay because timings matter. */
const passing = (pattern: RegExp): LineRule => ({ what: "passing tests", pattern });

const CARGO_STEPS = step(/^\s+(Compiling|Checking|Fresh|Downloaded|Downloading) \S+ v\d/);

export const PROGRAM_RULES: readonly ProgramRule[] = [
	{
		programs: ["npm", "pnpm", "yarn", "bun"],
		lines: [
			download(/^npm http (fetch|cache) .*\b(200|304)\b/),
			{ what: "progress updates", pattern: /^Progress: resolved \d+.*(?<!, done)$/ },
		],
	},
	{
		programs: ["vitest", "jest"],
		lines: [passing(/^\s*[\u2713\u221a] .*?(\s\d{1,2} ?ms|\(\d{1,2} ms\))$/)],
	},
	{ programs: ["pytest"], lines: [passing(/^\S+::.* PASSED\s+\[\s*\d+%\]$/)] },
	{ programs: ["cargo"], lines: [CARGO_STEPS, passing(/^test .* \.\.\. ok$/)] },
	{ programs: ["trunk"], lines: [CARGO_STEPS] },
	{
		programs: ["pip", "pip3", "uv"],
		lines: [
			download(/^\s*(Downloading|Using cached|Preparing) /),
			step(/^Requirement already satisfied: /),
			{ what: "progress updates", pattern: /^\s*[\u2501\u2578\u257a\s]{10,}.*\d+(\.\d+)?\/\d/ },
		],
	},
	{
		programs: ["poetry"],
		subcommands: /^(install|lock|update|add)$/,
		lines: [
			download(/^ {2}[-\u2022] Downloading /),
			{
				what: "progress updates",
				pattern: /^ {2}[-\u2022] (Installing|Updating) .*: (Pending|Downloading|Installing|Extracting)\b/,
			},
		],
	},
	{
		programs: ["bundle"],
		subcommands: /^(install|update)$/,
		lines: [step(/^Using \S+ \d/), download(/^Fetching \S+ \d/)],
	},
	{ programs: ["composer"], lines: [download(/^ {2}- Downloading /)] },
	{
		programs: ["brew"],
		lines: [download(/^==> (Downloading|Fetching) |^Already downloaded: |^#+\s+\d+(\.\d+)?%$/)],
	},
	{ programs: ["make", "gmake"], lines: [step(/^make\[\d+\]: (Entering|Leaving) directory /)] },
	{
		programs: ["mvn", "mvnw", "gradle", "gradlew"],
		lines: [
			download(/^(\[INFO\] )?(Downloading|Downloaded) from |^Download https?:/),
			step(/^> Task \S+ (UP-TO-DATE|NO-SOURCE|FROM-CACHE)$/),
		],
	},
	{ programs: ["swift"], subcommands: /^(build|test)$/, lines: [step(/^(\[\d+\/\d+\] )?(Compiling|Linking) /)] },
	{
		programs: ["terraform", "tofu"],
		lines: [
			step(/^\S+: (Refreshing state\.\.\.|Reading\.\.\.|Read complete after)/),
			{ what: "progress updates", pattern: /^\S+: Still (creating|destroying|modifying|reading)\.\.\. / },
		],
	},
	{ programs: ["ansible-playbook"], lines: [step(/^(ok|skipping): \[[^\]]+\]( => \(item=.*\))?$/)] },
	{ programs: ["pre-commit"], lines: [step(/^\[INFO\] (Installing environment|Once installed|This may take)/)] },
	// Only colours, progress and repeated lines.
	{ programs: ["tsc", "vite", "eslint", "biome", "prettier", "next", "webpack", "rollup", "turbo", "nx"], lines: [] },
	{ programs: ["rg", "grep"], lines: [], isSearch: true },
];

/** A line that may say something went wrong is never removed, whatever the rules say. */
export const KEEP_LINE =
	/error|warn|fail|fatal|panic|exception|traceback|denied|deprecat|vulnerab|critical|cannot|unable|conflict|timed? ?out/i;
