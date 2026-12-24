// Cleans text that agents wrote before anything draws it: no terminal control sequences, no control characters.

// CSI, OSC, DCS, SOS, PM and APC sequences (7-bit and 8-bit forms), then any other two-byte escape. A string
// sequence without its terminator runs to the end of the text: dropping too much is the safe side.
const SEQUENCES = new RegExp(
	[
		"\\x1b\\[[0-?]*[ -/]*[@-~]",
		"\\x9b[0-?]*[ -/]*[@-~]",
		"\\x1b[\\]PX^_][^\\x07\\x1b\\x9c]*(?:\\x07|\\x1b\\\\|\\x9c)?",
		"[\\x9d\\x90\\x98\\x9e\\x9f][^\\x07\\x1b\\x9c]*(?:\\x07|\\x1b\\\\|\\x9c)?",
		"\\x1b[ -/]*[0-~]?",
	].join("|"),
	"g",
);

// Everything below space except tab and newline, DEL, C1 controls, and the bidirectional overrides that can
// reorder the text around them.
const CONTROLS = /[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g;

/** Text with line breaks kept: sequences and control characters removed, tabs as spaces, line breaks as `\n`. */
export function cleanMultiline(text: string): string {
	return text.replace(SEQUENCES, "").replace(/\r\n?/g, "\n").replace(/\t/g, "    ").replace(CONTROLS, "");
}

/** One line of text: like {@link cleanMultiline}, with every run of line breaks and spaces around them as one space. */
export function cleanLine(text: string): string {
	return cleanMultiline(text)
		.replace(/\s*\n\s*/g, " ")
		.trim();
}
