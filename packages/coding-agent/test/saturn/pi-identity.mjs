// Runs Pi's own tests with Pi's identity (pi, ~/.pi, PI_CODING_AGENT_DIR), so upstream's test files stay unchanged:
// a Vite plugin for the source the tests import. pi-identity-preload.mjs does the same for what Node loads itself.
const ANCHOR = "const piConfigName";

/** The source of coding-agent's config module with Pi's identity, or undefined for any other module. */
export function withPiIdentity(path, source) {
	if (!/packages[\\/]coding-agent[\\/](src[\\/]config\.ts|dist[\\/]config\.js)$/.test(path)) return undefined;
	if (!source.includes(ANCHOR)) throw new Error(`${path} has no "${ANCHOR}": update test/saturn/pi-identity.mjs`);
	return source.replace(ANCHOR, `pkg.piConfig = { configDir: ".pi" }; ${ANCHOR}`);
}

export function piIdentity() {
	return {
		name: "pi-identity",
		enforce: "pre",
		transform: (code, id) => {
			const transformed = withPiIdentity(id, code);
			return transformed && { code: transformed, map: null };
		},
	};
}
