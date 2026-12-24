// The variables Pi's plugins read, pointing at Saturn's folders.
import { ENV_AGENT_DIR, ENV_SESSION_DIR, getAgentDir } from "../config.ts";

const PI_AGENT_DIR = "PI_CODING_AGENT_DIR";
const PI_SESSION_DIR = "PI_CODING_AGENT_SESSION_DIR";

/**
 * Point Pi's variables at Saturn's folders, for extensions and for child processes. Values from the user's shell
 * belong to their Pi and are replaced. Saturn itself reads only its own variables.
 */
export function exportPiEnv(): void {
	if (ENV_AGENT_DIR === PI_AGENT_DIR) return;
	process.env[PI_AGENT_DIR] = getAgentDir();
	const sessionDir = process.env[ENV_SESSION_DIR];
	if (sessionDir) process.env[PI_SESSION_DIR] = sessionDir;
	else delete process.env[PI_SESSION_DIR];
}
