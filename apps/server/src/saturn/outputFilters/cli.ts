#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import -- plain async code that runs outside the Effect runtime.
import * as NodeFSP from "node:fs/promises";
import * as NodeURL from "node:url";
import { filterServerToolOutput, type ServerToolOutputInput } from "./index.ts";

export interface OutputFilterCliOptions {
  readonly kind?: "shell" | "mcp" | "search" | "log";
  readonly command?: string;
  readonly filePath?: string;
  readonly input: string;
}

export async function runOutputFilterCli(options: OutputFilterCliOptions): Promise<string> {
  const kind = options.kind ?? (options.command ? "shell" : "mcp");
  let request: ServerToolOutputInput;
  switch (kind) {
    case "shell":
      request = { kind: "shell", command: options.command ?? "", output: options.input };
      break;
    case "search":
      request = { kind: "search", output: options.input };
      break;
    case "log":
      request = { kind: "log", filePath: options.filePath ?? "output.log", output: options.input };
      break;
    case "mcp":
    default:
      request = { kind: "mcp", output: options.input };
      break;
  }
  const filtered = await filterServerToolOutput(request);
  return filtered ?? options.input;
}

export function getOutputFilterCliPath(): string {
  return NodeURL.fileURLToPath(import.meta.url);
}

async function readStdin(): Promise<string> {
  const chunks: Array<Buffer> = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function parseArgs(argv: ReadonlyArray<string>): {
  kind?: "shell" | "mcp" | "search" | "log";
  command?: string;
  filePath?: string;
  inputFile?: string;
} {
  let kind: "shell" | "mcp" | "search" | "log" | undefined;
  let command: string | undefined;
  let filePath: string | undefined;
  let inputFile: string | undefined;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if ((arg === "--kind" || arg === "-k") && argv[i + 1]) {
      const value = argv[++i]!;
      if (value === "shell" || value === "mcp" || value === "search" || value === "log") {
        kind = value;
      }
    } else if ((arg === "--command" || arg === "-c") && argv[i + 1]) {
      command = argv[++i]!;
    } else if ((arg === "--file" || arg === "-f") && argv[i + 1]) {
      filePath = argv[++i]!;
    } else if ((arg === "--input" || arg === "-i") && argv[i + 1]) {
      inputFile = argv[++i]!;
    }
  }

  return {
    ...(kind ? { kind } : {}),
    ...(command ? { command } : {}),
    ...(filePath ? { filePath } : {}),
    ...(inputFile ? { inputFile } : {}),
  };
}

async function main(): Promise<void> {
  const parsed = parseArgs(process.argv.slice(2));
  const input = parsed.inputFile
    ? await NodeFSP.readFile(parsed.inputFile, "utf8")
    : await readStdin();
  const output = await runOutputFilterCli({
    ...(parsed.kind ? { kind: parsed.kind } : {}),
    ...(parsed.command ? { command: parsed.command } : {}),
    ...(parsed.filePath ? { filePath: parsed.filePath } : {}),
    input,
  });
  process.stdout.write(output);
}

const isEntrypoint =
  process.argv[1] !== undefined &&
  NodeURL.fileURLToPath(import.meta.url).toLowerCase() === process.argv[1].toLowerCase();

if (isEntrypoint) {
  void main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
