// Saturn's own tests, with Saturn's identity (vitest.config.ts runs Pi's tests with Pi's identity).
import { defineConfig, mergeConfig } from "vitest/config";
import { base } from "./vitest.config.ts";

export default mergeConfig(
	base,
	defineConfig({ test: { name: "pi-coding-agent-saturn", include: ["test/saturn/**/*.test.ts"], isolate: true } }),
);
