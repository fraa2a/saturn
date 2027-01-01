import * as NodeAssert from "node:assert/strict";
import { describe, it } from "vite-plus/test";
import {
  compactJson,
  compressMcpToolResult,
  createClaudePostToolUseHook,
  filterClaudeResult,
  filterDocument,
  filterOutput,
  filterSearch,
  findProgram,
  getOutputFilterCliPath,
  groupByFile,
  isLogFile,
  isPage,
  readPage,
  runOutputFilterCli,
  shortenLog,
  withNotices,
} from "./index.ts";

describe("outputFilters", () => {
  it("detects programs through launchers, pipes, and package runners", () => {
    NodeAssert.deepEqual(findProgram("pnpm exec vitest run"), {
      name: "vitest",
      subcommand: "run",
    });
    NodeAssert.deepEqual(findProgram("cd apps/web && cargo test --lib"), {
      name: "cargo",
      subcommand: "test",
    });
    NodeAssert.deepEqual(findProgram("git grep foo src/"), {
      name: "grep",
      subcommand: undefined,
    });
    NodeAssert.equal(findProgram("cargo test && npm install"), undefined);
  });

  it("filters routine cargo output while preserving errors and adding problem notice", () => {
    const compiling = Array.from(
      { length: 80 },
      (_, i) => `   Compiling crate_${i} v0.1.0 (https://example.com)`,
    ).join("\n");
    const output = `${compiling}\nerror[E0308]: mismatched types\nwarning: unused variable x\n`;
    const filtered = filterOutput("cargo build", output);
    NodeAssert.ok(filtered, "expected cargo build output to be filtered");
    NodeAssert.equal(filtered.showsProblems, true);
    NodeAssert.ok(filtered.text.includes("error[E0308]: mismatched types"));
    NodeAssert.ok(filtered.text.includes("warning: unused variable x"));
    NodeAssert.ok(!filtered.text.includes("Compiling crate_0"));

    const rendered = withNotices(filtered, "/tmp/out.log");
    NodeAssert.ok(rendered.includes("Every error and warning is shown."));
    NodeAssert.ok(rendered.includes("Full output: /tmp/out.log"));
  });

  it("compacts JSON arrays of objects into tables without losing data", () => {
    const items = Array.from({ length: 12 }, (_, i) => ({
      id: i + 1,
      name: `service-${i + 1}`,
      owner: { team: i % 2 === 0 ? "core" : "infra" },
      active: i % 2 === 0,
    }));
    const raw = JSON.stringify({ total: items.length, servers: items }, null, 2);
    const compacted = compactJson(raw);
    NodeAssert.ok(compacted);
    NodeAssert.equal(compacted.hasTables, true);
    NodeAssert.ok(compacted.text.includes("<table 1>, 12 rows"));
    NodeAssert.ok(compacted.text.includes("id,name,owner.team,active"));
    NodeAssert.ok(compacted.text.length < raw.length);
  });

  it("groups grep search output by file path", () => {
    const lines = Array.from(
      { length: 25 },
      (_, i) =>
        `apps/server/src/very/long/nested/path/example.ts:${i + 1}:const value_${i} = true;`,
    );
    const grouped = groupByFile(lines);
    NodeAssert.ok(grouped);
    NodeAssert.equal(grouped[0], "apps/server/src/very/long/nested/path/example.ts");
    NodeAssert.equal(grouped[1], "1:const value_0 = true;");
    const filtered = filterSearch(lines.join("\n"));
    NodeAssert.ok(filtered);
    NodeAssert.ok(filtered.length < lines.join("\n").length);
  });

  it("extracts readable text from HTML pages and skips localhost downloads", () => {
    const bodyText = Array.from(
      { length: 15 },
      (_, i) =>
        `<p>Paragraph ${i}: Saturn documentation explains how filtering works in detail.</p>`,
    ).join("\n");
    const html = `<!doctype html><html><head><style>body{color:red}</style><script>console.log("x")</script></head><body><h1>Docs</h1>${bodyText}<a href="https://example.com">Link</a></body></html>`;
    NodeAssert.equal(isPage(html), true);
    const readable = readPage(html);
    NodeAssert.ok(readable);
    NodeAssert.ok(readable.includes("# Docs"));
    NodeAssert.ok(readable.includes("[Link](https://example.com)"));
    NodeAssert.ok(!readable.includes("console.log"));

    const docFiltered = filterDocument(html.padEnd(2500, " "));
    NodeAssert.ok(docFiltered);
    const localhostSkipped = filterOutput("curl http://localhost:3000", html.padEnd(2500, " "));
    NodeAssert.equal(localhostSkipped, undefined);
  });

  it("shortens routine log lines while keeping errors, warnings, and 5xx lines", () => {
    NodeAssert.equal(isLogFile("server.log"), true);
    NodeAssert.equal(isLogFile("server.ts"), false);
    const lines = [
      ...Array.from(
        { length: 15 },
        (_, i) => `08:15:${String(i).padStart(2, "0")} info GET /orders/${100 + i} 200 14ms`,
      ),
      "08:15:30 info GET /orders/999 500 22ms",
      "08:15:31 error database connection failed",
    ];
    const shortened = shortenLog(lines.join("\n"));
    NodeAssert.ok(shortened);
    NodeAssert.ok(shortened.leftOut > 0);
    NodeAssert.ok(shortened.text.includes("routine]"));
    NodeAssert.ok(shortened.text.includes("500 22ms"));
    NodeAssert.ok(shortened.text.includes("database connection failed"));
  });

  it("filters Claude PostToolUse for Bash, Grep, and MCP, while leaving Read and failed commands untouched", async () => {
    const compiling = Array.from(
      { length: 80 },
      (_, i) => `   Compiling dep_${i} v1.0.0 (/registry)`,
    ).join("\n");
    const bashResult = (await filterClaudeResult(
      "Bash",
      { command: "cargo build" },
      { stdout: `${compiling}\nFinished dev target`, stderr: "" },
    )) as { stdout: string; stderr: string } | undefined;
    NodeAssert.ok(bashResult);
    NodeAssert.ok(bashResult.stdout.includes("Every error and warning is shown."));

    const failedBash = await filterClaudeResult(
      "Bash",
      { command: "cargo build" },
      { stdout: `${compiling}\nerror: failed`, stderr: "", exitCode: 1 },
    );
    NodeAssert.equal(failedBash, undefined);

    const readSkipped = await filterClaudeResult(
      "Read",
      { file_path: "a.log" },
      { stdout: compiling, stderr: "" },
    );
    NodeAssert.equal(readSkipped, undefined);

    const hook = createClaudePostToolUseHook();
    const hookOutput = await hook(
      {
        hook_event_name: "PostToolUse",
        session_id: "s1",
        transcript_path: "/tmp/t",
        cwd: "/tmp",
        tool_name: "Bash",
        tool_input: { command: "cargo build" },
        tool_response: { stdout: `${compiling}\nFinished`, stderr: "" },
        tool_use_id: "u1",
      },
      "u1",
      { signal: new AbortController().signal },
    );
    NodeAssert.ok("hookSpecificOutput" in hookOutput);
  });

  it("compresses MCP CallToolResult text blocks for all providers while preserving structuredContent and errors", async () => {
    const rows = Array.from({ length: 24 }, (_, i) => ({
      id: i + 1,
      name: `worker-${i + 1}`,
      provider: i % 2 === 0 ? "antigravity" : "opencode",
      status: "running",
    }));
    const rawJson = JSON.stringify({ workers: rows }, null, 2);
    const result = {
      content: [{ type: "text", text: rawJson }],
      structuredContent: { count: rows.length },
      isError: false,
    };

    const compressed = await compressMcpToolResult(result);
    NodeAssert.ok(compressed.content[0]!.text.length < rawJson.length);
    NodeAssert.ok(compressed.content[0]!.text.includes("<table 1>, 24 rows"));
    NodeAssert.deepEqual(compressed.structuredContent, { count: rows.length });

    const errorResult = {
      content: [{ type: "text", text: rawJson }],
      isError: true,
    };
    const untouchedError = await compressMcpToolResult(errorResult);
    NodeAssert.equal(untouchedError.content[0]!.text, rawJson);
  });

  it("exposes the universal CLI output filter helper for non-Claude providers", async () => {
    NodeAssert.ok(getOutputFilterCliPath().endsWith("cli.ts"));
    const compiling = Array.from(
      { length: 80 },
      (_, i) => `   Compiling dep_${i} v1.0.0 (/registry)`,
    ).join("\n");
    const output = await runOutputFilterCli({
      kind: "shell",
      command: "cargo build",
      input: `${compiling}\nerror[E0308]: mismatched types\n`,
    });
    NodeAssert.ok(output.includes("error[E0308]: mismatched types"));
    NodeAssert.ok(!output.includes("Compiling dep_0"));
  });

  it("bypasses lossy compression for visual/design MCP tools and design token commands", async () => {
    const htmlWithCssAndSvg =
      "<!doctype html><html><head><style>.card{background:#1E1E1E;border-radius:4px}</style></head><body>" +
      "<svg viewBox='0 0 24 24'><path d='M0 0h24v24H0z'/></svg>" +
      "<main>" +
      "<p>Design system token inspection content.</p>".repeat(80) +
      "</main></body></html>";
    const visualResult = {
      content: [{ type: "text", text: htmlWithCssAndSvg }],
      isError: false,
    };

    const previewUntouched = await compressMcpToolResult(visualResult, "preview_snapshot");
    NodeAssert.equal(previewUntouched.content[0]!.text, htmlWithCssAndSvg);

    const figmaUntouched = await filterClaudeResult("mcp__figma__get_design_context", {}, [
      { type: "text", text: htmlWithCssAndSvg },
    ]);
    NodeAssert.equal(figmaUntouched, undefined);

    const playwrightUntouched = await filterClaudeResult("mcp__playwright__browser_snapshot", {}, [
      { type: "text", text: htmlWithCssAndSvg },
    ]);
    NodeAssert.equal(playwrightUntouched, undefined);

    const tokensJson = JSON.stringify(
      {
        tokens: Array.from({ length: 30 }, (_, i) => ({
          name: `surface-${i}`,
          value: "#1E1E1E",
          role: "panel",
        })),
      },
      null,
      2,
    );
    NodeAssert.equal(filterOutput("node dump tokens.json", tokensJson), undefined);
  });
});
