const ROW = /^((?:[A-Za-z]:[\\/])?[^:]+):(\d+):/;
const TIMESTAMP = /^\W?(\d{4}[-/]\d\d|\d\d[-/]\d\d[-/]|[A-Z][a-z]{2} +\d+ )/;

export function groupByFile(lines: Array<string>): Array<string> | undefined {
  const paths = new Set<string>();
  for (const line of lines) {
    const filePath = ROW.exec(line)?.[1];
    if (filePath === undefined) continue;
    if (!/[./\\]/.test(filePath) || /^\d+$/.test(filePath) || TIMESTAMP.test(filePath)) {
      return undefined;
    }
    paths.add(filePath);
  }
  if (paths.size === 0) return undefined;

  const grouped: Array<string> = [];
  let current: string | undefined;
  for (const line of lines) {
    if (line === "" || line === "--") {
      grouped.push(line);
      continue;
    }
    const filePath = ROW.exec(line)?.[1] ?? findContextPath(line, paths, current);
    if (filePath === undefined) return undefined;
    if (filePath !== current) grouped.push(filePath);
    current = filePath;
    grouped.push(line.slice(filePath.length + 1));
  }
  return grouped;
}

function findContextPath(
  line: string,
  paths: Set<string>,
  current: string | undefined,
): string | undefined {
  const isUnder = (filePath: string) =>
    line.startsWith(`${filePath}-`) && /^\d+-/.test(line.slice(filePath.length + 1));
  if (current !== undefined && isUnder(current)) return current;
  return [...paths].find(isUnder);
}
