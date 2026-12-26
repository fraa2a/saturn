/** A unified diff with the line numbers of both sides. */

interface DiffLine {
	kind: "added" | "removed" | "context" | "hunk";
	before?: number;
	after?: number;
	text: string;
}

export function DiffView({ patch }: { patch: string }) {
	return (
		<div className="diff">
			<table>
				<tbody>
					{parsePatch(patch).map((line, index) => (
						// biome-ignore lint/suspicious/noArrayIndexKey: lines have no other identity
						<tr key={index} data-kind={line.kind}>
							<td>{line.before}</td>
							<td>{line.after}</td>
							<td>{line.text}</td>
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}

function parsePatch(patch: string): DiffLine[] {
	const lines: DiffLine[] = [];
	let before = 0;
	let after = 0;
	// What precedes the first hunk names the file, which the view already shows.
	const start = patch.search(/^@@ /mu);
	for (const line of patch.slice(Math.max(0, start)).trimEnd().split("\n")) {
		const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/u.exec(line);
		if (hunk) {
			before = Number(hunk[1]);
			after = Number(hunk[2]);
			if (lines.length > 0 || hunk[3]) lines.push({ kind: "hunk", text: hunk[3]!.trim() });
		} else if (line.startsWith("+")) {
			lines.push({ kind: "added", after: after++, text: line.slice(1) });
		} else if (line.startsWith("-")) {
			lines.push({ kind: "removed", before: before++, text: line.slice(1) });
		} else if (line.startsWith(" ") || line === "") {
			lines.push({ kind: "context", before: before++, after: after++, text: line.slice(1) });
		}
	}
	return lines;
}
