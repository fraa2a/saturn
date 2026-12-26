import { StringDecoder } from "node:string_decoder";

/** Splits on LF only: JSON strings may hold the other line separators that readline splits on. */
export function readLines(stream: NodeJS.ReadableStream, onLine: (line: string) => void): void {
	const decoder = new StringDecoder("utf8");
	let rest: string[] = [];
	stream.on("data", (chunk: Buffer) => {
		const parts = decoder.write(chunk).split("\n");
		rest.push(parts[0]!);
		if (parts.length === 1) return;
		onLine(rest.join(""));
		for (const line of parts.slice(1, -1)) onLine(line);
		rest = [parts.at(-1)!];
	});
}
