// oxlint-disable effecttsgo/node-builtin-import -- tests filesystem ingestion boundary into attachmentsDir.
import * as NodeAssert from "node:assert/strict";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { describe, it } from "vite-plus/test";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";

import { canReadThreadAttachment, resolveAttachmentPath } from "../attachmentStore.ts";
import { parseAttachArgument, parseModelOptions } from "../cli/thread.ts";
import {
  formatDelegatedAttachmentsManifest,
  ingestDelegatedAttachments,
} from "./delegateAttachments.ts";
import { validateModelOptions } from "./OrchestratorMcpService.ts";

// Minimal valid 1x1 PNG bytes.
const PNG_BYTES = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

describe("delegated reference attachments and model options (SAT-01 / SAT-04)", () => {
  it("ingests a local PNG into attachmentsDir under childThreadId and rejects unsafe paths", async () => {
    const tempDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "saturn-delegate-att-"));
    const attachmentsDir = NodePath.join(tempDir, "attachments");
    const refPath = NodePath.join(tempDir, "carbon-ref.png");
    await NodeFSP.writeFile(refPath, PNG_BYTES);

    try {
      const childThreadId = "11111111-1111-4111-8111-111111111111";
      const otherThreadId = "22222222-2222-4222-8222-222222222222";
      const result = await ingestDelegatedAttachments({
        attachmentsDir,
        childThreadId,
        commandId: "cmd-1",
        attachments: [{ path: refPath, role: "preserve" }],
      });

      NodeAssert.equal(result.attachments.length, 1);
      const [att] = result.attachments;
      NodeAssert.ok(att);
      NodeAssert.equal(att.type, "image");
      NodeAssert.equal(att.mimeType, "image/png");
      NodeAssert.equal(att.name, "carbon-ref.png");

      const stored = resolveAttachmentPath({ attachmentsDir, attachment: att });
      NodeAssert.ok(stored);
      const storedBytes = await NodeFSP.readFile(stored);
      NodeAssert.deepEqual(storedBytes, PNG_BYTES);

      const accessCheck = await Effect.runPromise(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const canRead = canReadThreadAttachment(fs, attachmentsDir);
          return {
            owner: yield* canRead(childThreadId, stored),
            other: yield* canRead(otherThreadId, stored),
          };
        }).pipe(Effect.provide(NodeFileSystem.layer)),
      );
      NodeAssert.deepEqual(accessCheck, { owner: true, other: false });

      // Manifest names role and hash cleanly.
      const manifest = formatDelegatedAttachmentsManifest(result.records);
      NodeAssert.ok(manifest.includes("preserve"));
      NodeAssert.ok(manifest.includes("carbon-ref.png"));

      // Relative and UNC paths are rejected.
      await NodeAssert.rejects(
        () =>
          ingestDelegatedAttachments({
            attachmentsDir,
            childThreadId: "thread-child-42",
            commandId: "cmd-2",
            attachments: [{ path: "relative/ref.png" }],
          }),
        /local absolute path/i,
      );
      await NodeAssert.rejects(
        () =>
          ingestDelegatedAttachments({
            attachmentsDir,
            childThreadId: "thread-child-42",
            commandId: "cmd-3",
            attachments: [{ path: "\\\\server\\share\\ref.png" }],
          }),
        /local absolute path/i,
      );
    } finally {
      await NodeFSP.rm(tempDir, { recursive: true, force: true });
    }
  });

  it("parses --attach roles safely on Windows paths and parses --option without requiring --provider/--model", async () => {
    const parsedWithRole = parseAttachArgument("preserve=D:\\refs\\shot.png", (v) => v);
    NodeAssert.deepEqual(parsedWithRole, { path: "D:\\refs\\shot.png", role: "preserve" });

    const parsedPlain = parseAttachArgument("C:\\Users\\demo\\shot.png", (v) => v);
    NodeAssert.deepEqual(parsedPlain, { path: "C:\\Users\\demo\\shot.png" });

    const options = await Effect.runPromise(
      parseModelOptions(["reasoningEffort=high", "fast=true"]),
    );
    NodeAssert.deepEqual(options, [
      { id: "reasoningEffort", value: "high" },
      { id: "fast", value: true },
    ]);
  });

  it("normalizes effort <-> reasoningEffort aliases against model optionDescriptors", async () => {
    const codexProvider = {
      instanceId: ProviderInstanceId.make("codex-home"),
      driverKind: ProviderDriverKind.make("codex"),
      models: [
        {
          slug: "gpt-5",
          capabilities: {
            optionDescriptors: [
              {
                id: "reasoningEffort",
                type: "select",
                label: "Reasoning",
                options: [
                  { id: "low", label: "Low" },
                  { id: "high", label: "High" },
                ],
              },
            ],
          },
        },
      ],
    } as unknown as ServerProvider;

    const normalized = await Effect.runPromise(
      validateModelOptions(codexProvider, "gpt-5", [{ id: "effort", value: "high" }]),
    );
    NodeAssert.deepEqual(normalized, [{ id: "reasoningEffort", value: "high" }]);

    // Unsupported value still fails explicitly.
    await NodeAssert.rejects(() =>
      Effect.runPromise(
        validateModelOptions(codexProvider, "gpt-5", [{ id: "effort", value: "extreme" }]),
      ),
    );
  });
});
