// Preloaded with --import in the test workers and in the Node processes the tests start (vitest.config.ts).
import { registerHooks } from "node:module";
import { withPiIdentity } from "./pi-identity.mjs";

registerHooks({
	load(url, context, nextLoad) {
		const result = nextLoad(url, context);
		if (!/\/config\.[jt]s$/.test(url)) return result;
		const source = withPiIdentity(url, String(result.source));
		return source === undefined ? result : { ...result, source };
	},
});
