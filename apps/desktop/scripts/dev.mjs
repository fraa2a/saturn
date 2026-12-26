// Serves the page while it is edited and builds the engine once. Tauri runs it for `npm run dev`; a change in
// src/engine needs a restart.
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { buildEngine } from "./build.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
await buildEngine();
const server = await createServer({ configFile: resolve(root, "vite.config.ts") });
await server.listen();
server.printUrls();
