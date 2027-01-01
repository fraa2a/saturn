// oxlint-disable effecttsgo/node-builtin-import -- tests filesystem ingestion boundary into attachmentsDir.
import * as NodeAssert from "node:assert/strict";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { describe, it } from "@effect/vitest";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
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
  it.live(
    "ingests a local PNG into attachmentsDir under childThreadId and rejects unsafe paths",
    () =>
      Effect.gen(function* () {
        const tempDir = yield* Effect.promise(() =>
          NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "saturn-delegate-att-")),
        );
        const attachmentsDir = NodePath.join(tempDir, "attachments");
        const refPath = NodePath.join(tempDir, "carbon-ref.png");

        return yield* Effect.gen(function* () {
          yield* Effect.promise(() => NodeFSP.writeFile(refPath, PNG_BYTES));

          const childThreadId = "11111111-1111-4111-8111-111111111111";
          const otherThreadId = "22222222-2222-4222-8222-222222222222";
          const result = yield* Effect.promise(() =>
            ingestDelegatedAttachments({
              attachmentsDir,
              childThreadId,
              commandId: "cmd-1",
              attachments: [{ path: refPath, role: "preserve" }],
            }),
          );

          NodeAssert.equal(result.attachments.length, 1);
          const [att] = result.attachments;
          NodeAssert.ok(att);
          NodeAssert.equal(att.type, "image");
          NodeAssert.equal(att.mimeType, "image/png");
          NodeAssert.equal(att.name, "carbon-ref.png");

          const stored = resolveAttachmentPath({ attachmentsDir, attachment: att });
          NodeAssert.ok(stored);
          const storedBytes = yield* Effect.promise(() => NodeFSP.readFile(stored));
          NodeAssert.deepEqual(storedBytes, PNG_BYTES);

          const fs = yield* FileSystem.FileSystem;
          const canRead = canReadThreadAttachment(fs, attachmentsDir);
          const accessCheck = {
            owner: yield* canRead(childThreadId, stored),
            other: yield* canRead(otherThreadId, stored),
          };
          NodeAssert.deepEqual(accessCheck, { owner: true, other: false });

          const manifest = formatDelegatedAttachmentsManifest(result.records);
          NodeAssert.ok(manifest.includes("preserve"));
          NodeAssert.ok(manifest.includes("carbon-ref.png"));

          yield* Effect.promise(() =>
            NodeAssert.rejects(
              () =>
                ingestDelegatedAttachments({
                  attachmentsDir,
                  childThreadId: "thread-child-42",
                  commandId: "cmd-2",
                  attachments: [{ path: "relative/ref.png" }],
                }),
              /local absolute path/i,
            ),
          );
          yield* Effect.promise(() =>
            NodeAssert.rejects(
              () =>
                ingestDelegatedAttachments({
                  attachmentsDir,
                  childThreadId: "thread-child-42",
                  commandId: "cmd-3",
                  attachments: [{ path: "\\\\server\\share\\ref.png" }],
                }),
              /local absolute path/i,
            ),
          );
        }).pipe(
          Effect.ensuring(
            Effect.promise(() => NodeFSP.rm(tempDir, { recursive: true, force: true })),
          ),
        );
      }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect(
    "parses --attach roles safely on Windows paths and parses --option without requiring --provider/--model",
    () =>
      Effect.gen(function* () {
        const parsedWithRole = parseAttachArgument("preserve=D:\\refs\\shot.png", (v) => v);
        NodeAssert.deepEqual(parsedWithRole, { path: "D:\\refs\\shot.png", role: "preserve" });

        const parsedPlain = parseAttachArgument("C:\\Users\\demo\\shot.png", (v) => v);
        NodeAssert.deepEqual(parsedPlain, { path: "C:\\Users\\demo\\shot.png" });

        const options = yield* parseModelOptions(["reasoningEffort=high", "fast=true"]);
        NodeAssert.deepEqual(options, [
          { id: "reasoningEffort", value: "high" },
          { id: "fast", value: true },
        ]);
      }),
  );

  it.effect("normalizes effort <-> reasoningEffort aliases against model optionDescriptors", () =>
    Effect.gen(function* () {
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

      const normalized = yield* validateModelOptions(codexProvider, "gpt-5", [
        { id: "effort", value: "high" },
      ]);
      NodeAssert.deepEqual(normalized, [{ id: "reasoningEffort", value: "high" }]);

      const failed = yield* Effect.exit(
        validateModelOptions(codexProvider, "gpt-5", [{ id: "effort", value: "extreme" }]),
      );
      NodeAssert.equal(Exit.isFailure(failed), true);
    }),
  );
});
