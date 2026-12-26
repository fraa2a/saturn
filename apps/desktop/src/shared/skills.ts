/** Skills in a user message: `$name` when written, a block with the whole skill once the agent received it. */

const SKILL_BLOCK = /^<skill name="([^"]+)" location="[^"]+">\n[\s\S]*?\n<\/skill>(?:\n\n)?/u;

/** The names of the skills a message starts with and the user's own text after them. */
export function splitSkills(message: string): { skills: string[]; text: string } {
	const skills: string[] = [];
	let text = message;
	for (let match = SKILL_BLOCK.exec(text); match; match = SKILL_BLOCK.exec(text)) {
		skills.push(match[1]!);
		text = text.slice(match[0].length);
	}
	return { skills, text };
}
