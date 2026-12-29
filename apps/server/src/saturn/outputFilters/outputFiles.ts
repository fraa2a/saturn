// oxlint-disable effecttsgo/node-builtin-import -- plain async code that runs outside the Effect runtime.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

const OUTPUT_FILE_MODE = 0o600;

function createOutputFilePath(prefix: string, extension: string): string {
  return NodePath.join(
    NodeOS.tmpdir(),
    `${prefix}-${NodeCrypto.randomBytes(8).toString("hex")}${extension}`,
  );
}

export async function writeOutputFile(
  prefix: string,
  extension: string,
  data: string | Uint8Array,
): Promise<string> {
  const filePath = createOutputFilePath(prefix, extension);
  await NodeFSP.writeFile(filePath, data, { mode: OUTPUT_FILE_MODE, flag: "wx" });
  return filePath;
}
