// Turns a web page into the text a reader sees: headings, lists, tables, code and links.

/** Pages with less text are built by their scripts, which then hold the only content. */
const MIN_TEXT = 500;
const TOKEN = /<!--[\s\S]*?-->|<!\w[^>]*>|<(\/?)([a-zA-Z][\w:-]*)((?:"[^"]*"|'[^']*'|[^'">])*)>|[^<]+|</g;
const BULLET = "- ";
const HIDDEN = new Set(["script", "style", "noscript", "svg", "template", "iframe", "object", "canvas"]);
const BLOCKS = new Set(
	"address article aside blockquote body br dd details dialog div dl dt fieldset figcaption figure footer form header hr main nav ol p section summary table tbody thead title tr ul".split(
		" ",
	),
);
const ENTITIES: Record<string, string> = {
	amp: "&",
	lt: "<",
	gt: ">",
	quot: '"',
	apos: "'",
	nbsp: " ",
	copy: "\u00a9",
	reg: "\u00ae",
	trade: "\u2122",
	hellip: "\u2026",
	ndash: "\u2013",
	mdash: "\u2014",
	lsquo: "\u2018",
	rsquo: "\u2019",
	ldquo: "\u201c",
	rdquo: "\u201d",
	laquo: "\u00ab",
	raquo: "\u00bb",
	bull: "\u2022",
	middot: "\u00b7",
	times: "\u00d7",
	rarr: "\u2192",
	larr: "\u2190",
	euro: "\u20ac",
	pound: "\u00a3",
	deg: "\u00b0",
};

export function isPage(source: string): boolean {
	// A comment ends at its first `-->`: with a second way to read it, a page made of comments would take forever.
	return /^\s*(<\?xml[^>]*>\s*)?(<!--(?:(?!-->)[\s\S])*-->\s*)*<(!doctype html|html)[\s>]/i.test(source);
}

/** The readable text of an HTML page, or undefined when it holds too little of it. */
export function readPage(source: string): string | undefined {
	const lines: string[] = [];
	let line = "";
	let hidden: string | undefined;
	let isPreformatted = false;
	const links: { href: string; row: number; start: number }[] = [];
	const endLine = () => {
		// A bullet waits for its text, which often sits in a block of its own.
		if (line === BULLET) return;
		if (/[^\s|]/.test(line)) lines.push(line.trimEnd());
		line = "";
	};
	const startParagraph = () => {
		endLine();
		if (line === "" && lines.length > 0 && lines.at(-1) !== "") lines.push("");
	};
	for (const [token, slash, tag, attributes = ""] of source.matchAll(TOKEN)) {
		const name = tag?.toLowerCase();
		const isClosing = slash === "/";
		if (hidden) {
			if (isClosing && name === hidden) hidden = undefined;
		} else if (name === undefined) {
			if (token.startsWith("<!")) continue;
			const text = decodeEntities(token);
			if (isPreformatted) {
				const [first, ...rest] = text.split("\n");
				line += first;
				for (const next of rest) {
					lines.push(line);
					line = next;
				}
			} else {
				const flat = text.replace(/\s+/g, " ");
				line += line === "" || line.endsWith(" ") ? flat.trimStart() : flat;
			}
		} else if (HIDDEN.has(name)) {
			if (!isClosing && !attributes.endsWith("/")) hidden = name;
		} else if (/^h[1-6]$/.test(name)) {
			startParagraph();
			if (!isClosing) line = `${"#".repeat(Number(name[1]))} `;
		} else if (name === "pre") {
			endLine();
			if (isClosing !== isPreformatted) continue;
			lines.push("```");
			isPreformatted = !isClosing;
		} else if (name === "li") {
			endLine();
			if (!isClosing) line = BULLET;
		} else if (name === "td" || name === "th") {
			if (isClosing) line += " | ";
		} else if (name === "a") {
			if (!isClosing) {
				const href = attribute(attributes, "href");
				// Links inside the page say nothing here.
				links.push({ href: /^(#|javascript:)/i.test(href) ? "" : href, row: lines.length, start: line.length });
				continue;
			}
			const link = links.pop();
			if (!link?.href) continue;
			const start = link.row === lines.length ? link.start : 0;
			const label = line.slice(start).trim();
			if (label)
				line = `${line.slice(0, start)}${line.slice(start).startsWith(" ") ? " " : ""}[${label}](${link.href})`;
		} else if (name === "img") {
			const label = attribute(attributes, "alt");
			if (label) line += `[image: ${label}]`;
		} else if (name === "p" && !isClosing) {
			startParagraph();
		} else if (BLOCKS.has(name)) {
			endLine();
		}
	}
	endLine();
	const text = lines.join("\n").trim();
	return text.length < MIN_TEXT ? undefined : text;
}

function attribute(attributes: string, name: string): string {
	const match = new RegExp(`(?:^|\\s)${name}\\s*=\\s*("[^"]*"|'[^']*'|[^\\s"'>]+)`, "i").exec(attributes);
	return match ? decodeEntities(match[1]!.replace(/^["']|["']$/g, "")).trim() : "";
}

function decodeEntities(text: string): string {
	return text.replace(/&(?:#x([\da-f]+)|#(\d+)|(\w+));/gi, (entity, hex, decimal, name) => {
		if (name) return ENTITIES[name] ?? entity;
		const code = hex ? Number.parseInt(hex, 16) : Number(decimal);
		return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity;
	});
}
