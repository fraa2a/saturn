import { Brain, FileText, FolderSearch, Pencil, Search, SquareTerminal, Wrench } from "lucide-react";
import type { Step } from "../state/turns.ts";

const ICONS: Record<string, typeof Wrench> = {
	bash: SquareTerminal,
	powershell: SquareTerminal,
	read: FileText,
	edit: Pencil,
	write: Pencil,
	grep: Search,
	find: FolderSearch,
	ls: FolderSearch,
};

export function StepIcon({ step }: { step: Step }) {
	const Icon =
		step.kind === "thought" ? Brain : step.kind === "command" ? SquareTerminal : (ICONS[step.name] ?? Wrench);
	return <Icon size={14} aria-hidden="true" />;
}
