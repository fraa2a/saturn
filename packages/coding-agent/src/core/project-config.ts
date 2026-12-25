// Where a project keeps its settings and resources: Saturn's own folder, else Pi's.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { CONFIG_DIR_NAME } from "../config.ts";
import { canonicalizePath, pathsEqual } from "../utils/paths.ts";

const PI_CONFIG_DIR_NAME = ".pi";

/** The project folders, for messages. */
export const PROJECT_CONFIG_DIRS_LABEL =
	CONFIG_DIR_NAME === PI_CONFIG_DIR_NAME ? CONFIG_DIR_NAME : `${CONFIG_DIR_NAME} and ${PI_CONFIG_DIR_NAME}`;

/**
 * Path of a project's `entry` (`settings.json`, `extensions`, ...): in `.saturn`, or in `.pi` when only that has it.
 * Project trust and every loader resolve through here, so trust covers whatever `.pi` provides.
 */
export function projectConfigPath(cwd: string, entry: string): string {
	const own = join(cwd, CONFIG_DIR_NAME, entry);
	if (existsSync(own)) return own;
	const pi = join(cwd, PI_CONFIG_DIR_NAME, entry);
	// In the home directory, .pi is Pi's own home and not a project folder.
	if (!existsSync(pi) || pathsEqual(canonicalizePath(cwd), canonicalizePath(homedir()))) return own;
	return pi;
}

/** Folder of the project's settings file: relative paths in it resolve here, and its packages are installed here. */
export function projectSettingsDir(cwd: string): string {
	return dirname(projectConfigPath(cwd, "settings.json"));
}
