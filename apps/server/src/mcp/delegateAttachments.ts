// oxlint-disable effecttsgo/node-builtin-import -- file validation and copy into attachmentsDir runs as a focused boundary helper.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as Schema from "effect/Schema";

import {
  ChatAttachmentId,
  getProviderAttachmentLimitError,
  isProviderSendTurnSupportedImageMimeType,
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
  type ChatAttachment,
} from "@t3tools/contracts/chatAttachment";
import type { OrchestratorMcpReferenceAttachment } from "@t3tools/contracts/orchestratorMcp";
import { imageMimeTypeFromBytes } from "@t3tools/shared/image";

import {
  attachmentFileExtension,
  createDeterministicAttachmentId,
  resolveAttachmentPath,
} from "../attachmentStore.ts";
import { inferImageExtension } from "../imageMime.ts";

export interface IngestedDelegatedAttachment {
  readonly attachment: ChatAttachment;
  readonly role: "inspiration" | "preserve" | "avoid";
  readonly sha256: string;
}

export interface IngestDelegatedAttachmentsResult {
  readonly attachments: ReadonlyArray<ChatAttachment>;
  readonly records: ReadonlyArray<IngestedDelegatedAttachment>;
}

const decodeChatAttachmentId = Schema.decodeSync(ChatAttachmentId);

const MIME_BY_EXTENSION: Readonly<Record<string, string>> = {
  ".md": "text/markdown",
  ".txt": "text/plain",
  ".json": "application/json",
  ".css": "text/css",
  ".html": "text/html",
  ".svg": "image/svg+xml",
  ".pdf": "application/pdf",
};

function isNetworkPath(rawPath: string): boolean {
  return rawPath.startsWith("\\\\") || rawPath.startsWith("//");
}

function safeFileName(rawPath: string): string {
  const base = NodePath.basename(rawPath).trim();
  const cleaned = base.replace(/[\r\n\t\0]/g, "").slice(0, 255);
  return cleaned || "reference.bin";
}

function extensionForFile(fileName: string, mimeType: string, isImage: boolean): string {
  if (isImage) {
    return inferImageExtension({ mimeType, fileName });
  }
  return attachmentFileExtension(fileName);
}

/**
 * Validates host-provided reference files and copies them into Saturn's `attachmentsDir`
 * under the derived `childThreadId` (never inside the project workspace).
 */
export async function ingestDelegatedAttachments(input: {
  readonly attachmentsDir: string;
  readonly childThreadId: string;
  readonly commandId: string;
  readonly attachments: ReadonlyArray<OrchestratorMcpReferenceAttachment>;
}): Promise<IngestDelegatedAttachmentsResult> {
  if (input.attachments.length === 0) {
    return { attachments: [], records: [] };
  }

  await NodeFSP.mkdir(input.attachmentsDir, { recursive: true });
  const records: Array<IngestedDelegatedAttachment> = [];
  const attachments: Array<ChatAttachment> = [];

  for (let index = 0; index < input.attachments.length; index += 1) {
    const item = input.attachments[index]!;
    const rawPath = item.path.trim();
    if (!NodePath.isAbsolute(rawPath) || isNetworkPath(rawPath)) {
      throw new Error(`Attachment path must be a local absolute path: ${rawPath}`);
    }

    const stat = await NodeFSP.stat(rawPath).catch(() => null);
    if (stat === null || !stat.isFile()) {
      throw new Error(`Attachment file does not exist or is not a regular file: ${rawPath}`);
    }
    if (stat.size <= 0) {
      throw new Error(`Attachment file is empty: ${rawPath}`);
    }
    if (stat.size > PROVIDER_SEND_TURN_MAX_FILE_BYTES) {
      throw new Error(
        `Attachment file exceeds ${PROVIDER_SEND_TURN_MAX_FILE_BYTES} bytes: ${rawPath}`,
      );
    }

    const bytes = await NodeFSP.readFile(rawPath);
    const detectedImageMime = imageMimeTypeFromBytes(bytes);
    const isNativeImage =
      detectedImageMime !== null && isProviderSendTurnSupportedImageMimeType(detectedImageMime);

    if (isNativeImage && bytes.byteLength > PROVIDER_SEND_TURN_MAX_IMAGE_BYTES) {
      throw new Error(
        `Image attachment exceeds ${PROVIDER_SEND_TURN_MAX_IMAGE_BYTES} bytes: ${rawPath}`,
      );
    }

    const fileName = safeFileName(rawPath);
    const extLower = NodePath.extname(fileName).toLowerCase();
    const mimeType = isNativeImage
      ? detectedImageMime
      : (MIME_BY_EXTENSION[extLower] ?? "application/octet-stream");
    const extension = extensionForFile(fileName, mimeType, isNativeImage);
    const sha256 = NodeCrypto.createHash("sha256").update(bytes).digest("hex");
    const baseId = createDeterministicAttachmentId(
      input.childThreadId,
      `${input.commandId}:${index}:${sha256}`,
    );
    if (baseId === null) {
      throw new Error(`Unable to derive attachment id for child thread ${input.childThreadId}`);
    }
    const extSuffix = extension.replace(/^\./, "").toLowerCase();
    const attachmentId = decodeChatAttachmentId(
      isNativeImage ? baseId : `${baseId}-${extSuffix || "bin"}`,
    );

    const attachment: ChatAttachment = isNativeImage
      ? {
          type: "image",
          id: attachmentId,
          name: fileName,
          mimeType,
          sizeBytes: bytes.byteLength,
        }
      : {
          type: "file",
          id: attachmentId,
          name: fileName,
          mimeType,
          sizeBytes: bytes.byteLength,
        };

    const destPath = resolveAttachmentPath({
      attachmentsDir: input.attachmentsDir,
      attachment,
    });
    if (destPath === null) {
      throw new Error(`Unable to resolve attachment storage path for ${fileName}`);
    }
    await NodeFSP.writeFile(destPath, bytes);
    attachments.push(attachment);
    records.push({
      attachment,
      role: item.role ?? "inspiration",
      sha256,
    });
  }

  const limitError = getProviderAttachmentLimitError(attachments);
  if (limitError !== undefined && limitError !== null) {
    throw new Error(limitError);
  }

  return { attachments, records };
}

export function formatDelegatedAttachmentsManifest(
  records: ReadonlyArray<IngestedDelegatedAttachment>,
): string {
  if (records.length === 0) return "";
  const lines = records.map(
    (record) =>
      `- [${record.role} | ${record.attachment.type} | ${record.attachment.mimeType} | sha256:${record.sha256.slice(0, 12)}] ${record.attachment.name}`,
  );
  return `\n\n## Attached references\n${lines.join("\n")}`;
}
