// What Saturn, a fork of Pi, does differently from the official Pi distribution.
import { APP_DISPLAY_NAME, APP_NAME, CONFIG_DIR_NAME, PACKAGE_NAME } from "../config.ts";

/**
 * True in the official Pi distribution. Forks must not install Pi's releases over themselves, announce them, or send
 * their bug reports to Pi's developers. Same test as first-time setup (cli/startup-ui.ts).
 */
export const IS_OFFICIAL_PI =
	PACKAGE_NAME === "@earendil-works/pi-coding-agent" && APP_NAME === "pi" && CONFIG_DIR_NAME === ".pi";

/** Printed instead of a self-update. */
export const SELF_UPDATE_OFF_MESSAGE = `${APP_DISPLAY_NAME} cannot update itself yet. Update the checkout or package that provides it.
To update installed packages, run: ${APP_NAME} update --extensions`;

/** Title of the documentation section in the system prompt. The bundled documentation is Pi's. */
export const DOCUMENTATION_TITLE = IS_OFFICIAL_PI
	? "Pi documentation"
	: `Documentation of Pi, which ${APP_DISPLAY_NAME} is built on. Where it says pi, ~/.pi or .pi/, use ${APP_NAME}, ~/${CONFIG_DIR_NAME} or ${CONFIG_DIR_NAME}/`;
