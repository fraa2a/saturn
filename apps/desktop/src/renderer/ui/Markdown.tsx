import { memo, type ReactElement } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { CodeBlock } from "./CodeBlock.tsx";

const PLUGINS = [remarkGfm];

const COMPONENTS: Components = {
	a: ({ href, children }) => (
		<a href={href} target="_blank" rel="noreferrer" title={href}>
			{children}
		</a>
	),
	// A picture on the web would tell its server that the conversation is open: it stays a link.
	img: ({ src, alt }) => (
		<a href={String(src)} target="_blank" rel="noreferrer">
			{alt || String(src)}
		</a>
	),
	pre: ({ children }) => {
		const { className = "", children: code } = (children as ReactElement<{ className?: string; children?: unknown }>)
			.props;
		return (
			<CodeBlock language={/language-(\S+)/u.exec(className)?.[1]} code={String(code ?? "").replace(/\n$/u, "")} />
		);
	},
	table: ({ children }) => (
		<div className="table-scroll">
			<table>{children}</table>
		</div>
	),
};

export const Markdown = memo(function Markdown({ text }: { text: string }) {
	return (
		<div className="markdown">
			<ReactMarkdown remarkPlugins={PLUGINS} components={COMPONENTS}>
				{text}
			</ReactMarkdown>
		</div>
	);
});
