import { randomBytes } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const OUTPUT_FILE_MODE = 0o600;

function createOutputFilePath(prefix: string, extension: string): string {
  return join(tmpdir(), `${prefix}-${randomBytes(8).toString("hex")}${extension}`);
}

export async function writeOutputFile(
  prefix: string,
  extension: string,
  data: string | Uint8Array,
): Promise<string> {
  const filePath = createOutputFilePath(prefix, extension);
  await writeFile(filePath, data, { mode: OUTPUT_FILE_MODE, flag: "wx" });
  return filePath;
}
