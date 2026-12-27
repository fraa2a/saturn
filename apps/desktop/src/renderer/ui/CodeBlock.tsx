import { useEffect, useState } from "react";
import { type HighlightedLine, highlight } from "../lib/highlight.ts";
import { CopyButton } from "./elements/message-actions.tsx";

export function CodeBlock({ code, language }: { code: string; language?: string }) {
	return (
		<figure className="code-block">
			<figcaption>
				<span>{language ?? "text"}</span>
				<CopyButton text={code} label="Copy code" />
			</figcaption>
			<pre>
				<HighlightedCode code={code} language={language} />
			</pre>
		</figure>
	);
}

/** Plain until its colours are ready, and while they catch up with text still being written. */
export function HighlightedCode({ code, language }: { code: string; language?: string }) {
	const [result, setResult] = useState<{ code: string; lines: HighlightedLine[] }>();
	useEffect(() => {
		let isCurrent = true;
		void highlight(code, language).then((lines) => {
			if (isCurrent && lines) setResult({ code, lines });
		});
		return () => {
			isCurrent = false;
		};
	}, [code, language]);
	if (result?.code !== code) return <code>{code}</code>;
	return (
		<code>
			{result.lines.map((line, index) => (
				// biome-ignore lint/suspicious/noArrayIndexKey: lines have no other identity
				<span key={index}>
					{line.map(({ offset, color, content }) => (
						<span key={offset} style={{ color }}>
							{content}
						</span>
					))}
					{"\n"}
				</span>
			))}
		</code>
	);
}
