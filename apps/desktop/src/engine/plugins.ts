/** Installed packages (extensions, skills, prompts) and the few settings the app shows. */

import { homedir } from "node:os";
import { DefaultPackageManager, getAgentDir, SettingsManager } from "@earendil-works/pi-coding-agent";
import type { InstalledPlugin, Preferences } from "../shared/api.ts";

export function listPlugins(cwd: string): InstalledPlugin[] {
	return createManager(cwd)
		.listConfiguredPackages()
		.map(({ source, scope, installedPath }) => ({ source, scope, installed: installedPath !== undefined }));
}

export async function installPlugin(source: string): Promise<void> {
	await createManager(homedir()).installAndPersist(source);
}

export async function removePlugin(source: string): Promise<void> {
	await createManager(homedir()).removeAndPersist(source);
}

export function getPreferences(): Preferences {
	const settings = SettingsManager.create(homedir());
	return {
		autoCompaction: settings.getCompactionEnabled(),
		autoRetry: settings.getRetryEnabled(),
		projectTrust: settings.getDefaultProjectTrust(),
	};
}

export async function setPreferences(preferences: Preferences): Promise<void> {
	const settings = SettingsManager.create(homedir());
	settings.setCompactionEnabled(preferences.autoCompaction);
	settings.setRetryEnabled(preferences.autoRetry);
	settings.setDefaultProjectTrust(preferences.projectTrust);
	await settings.flush();
}

export async function setDefaultModel(provider: string, modelId: string): Promise<void> {
	const settings = SettingsManager.create(homedir());
	settings.setDefaultModelAndProvider(provider, modelId);
	await settings.flush();
}

function createManager(cwd: string): DefaultPackageManager {
	return new DefaultPackageManager({
		cwd,
		agentDir: getAgentDir(),
		settingsManager: SettingsManager.create(cwd),
		commandOutput: "capture",
	});
}
