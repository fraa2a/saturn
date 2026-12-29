import { KEEP_LINE } from "./rules.ts";

const LOG_FILE = /\.log(\.\d+)?$/i;
const MIN_ROUTINE = 10;
const EXAMPLES = 3;
const MIN_GAP = 3;
const FAILED_STATUS = /(^|[\s=:"])[45]\d\d($|[\s,;"])/;
const IDS = /\b(?=[0-9a-f-]*\d)[0-9a-f][0-9a-f-]{7,}\b/gi;

export interface ShortLog {
  readonly text: string;
  readonly leftOut: number;
}

export function isLogFile(filePath: string): boolean {
  return LOG_FILE.test(filePath);
}

export function shortenLog(source: string): ShortLog | undefined {
  const lines = source.split("\n");
  const kinds = lines.map(findKind);
  const totals = new Map<string, number>();
  for (const kind of kinds) {
    if (kind !== undefined) totals.set(kind, (totals.get(kind) ?? 0) + 1);
  }

  const seen = new Map<string, number>();
  const isRoutine = kinds.map((kind) => {
    if (kind === undefined || totals.get(kind)! < MIN_ROUTINE) return false;
    const count = (seen.get(kind) ?? 0) + 1;
    seen.set(kind, count);
    return count > EXAMPLES;
  });

  const shown: Array<string> = [];
  let leftOut = 0;
  for (let start = 0; start < lines.length; ) {
    let end = start;
    while (end < lines.length && isRoutine[end]) end++;
    if (end - start >= MIN_GAP) {
      shown.push(`[lines ${start + 1}-${end}: routine]`);
      leftOut += end - start;
    } else {
      end = Math.max(end, start + 1);
      shown.push(...lines.slice(start, end));
    }
    start = end;
  }
  return leftOut > 0 ? { text: shown.join("\n"), leftOut } : undefined;
}

function findKind(line: string): string | undefined {
  if (/^\s|^$/.test(line) || KEEP_LINE.test(line) || FAILED_STATUS.test(line)) return undefined;
  return line.replace(IDS, (id) => (/^[\d-]+$/.test(id) ? id : "x")).replace(/\d/g, "0");
}
