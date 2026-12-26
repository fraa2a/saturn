/** Where the agent's code is. `SATURN_RUNTIME` is set by scripts/build.mjs: relative in a packaged app. */

import { fileURLToPath } from "node:url";

declare const SATURN_RUNTIME: string;

export const AGENT_ENTRY = fileURLToPath(new URL(`${SATURN_RUNTIME}/rpc-entry.js`, import.meta.url));
