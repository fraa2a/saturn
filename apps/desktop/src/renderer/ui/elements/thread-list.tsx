/** Conversations under a heading. A row's actions take the place of its time while it is pointed at. */

import type { ReactNode } from "react";
import { Icon } from "../Icon.tsx";
import { cn, GroupLabel, mono } from "./surfaces.tsx";

export interface ThreadItem {
	id: string;
	title: string;
	/** Shown by the pointer resting on the row. */
	hint: string;
	/** Its age, or a mark of what it is doing. */
	status: ReactNode;
	onOpen: () => void;
	/** Missing until the conversation has a file. */
	onRename?: () => void;
	onDelete?: () => void;
}

interface ThreadListProps {
	name: string;
	threads: readonly ThreadItem[];
	activeId?: string;
	children?: ReactNode;
}

const action =
	"rounded-full p-1 text-muted-foreground transition-colors hover:bg-foreground/[0.09] hover:text-foreground";

export function ThreadList({ name, threads, activeId, children }: ThreadListProps) {
	return (
		<section data-slot="thread-list" aria-label={name} className="mb-4 flex flex-col gap-0.5">
			<h2 className="flex h-7 items-center ps-3 pe-10">
				<GroupLabel className="truncate">{name}</GroupLabel>
			</h2>
			{threads.map(({ id, title, hint, status, onOpen, onRename, onDelete }) => {
				const isActive = id === activeId;
				return (
					<div
						key={id}
						className={cn(
							"group relative flex w-full items-center rounded-xl text-[13.5px] transition-colors",
							isActive
								? "bg-foreground/[0.09]"
								: "text-foreground/75 hover:bg-foreground/[0.04] hover:text-foreground",
						)}
					>
						<button
							type="button"
							title={hint}
							aria-current={isActive ? "page" : undefined}
							onClick={onOpen}
							className={cn(
								"flex h-8.5 min-w-0 flex-1 items-center gap-2 rounded-xl px-3 text-start",
								onRename && "group-focus-within:pe-16 group-hover:pe-16",
							)}
						>
							<span className="min-w-0 flex-1 truncate">{title}</span>
							<span
								className={cn(
									mono,
									"flex shrink-0 items-center text-muted-foreground tabular-nums",
									onRename && "group-focus-within:hidden group-hover:hidden",
								)}
							>
								{status}
							</span>
						</button>
						{onRename && (
							<div className="absolute end-2 flex items-center gap-0.5 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100">
								<button
									type="button"
									title="Rename"
									aria-label={`Rename ${title}`}
									onClick={onRename}
									className={action}
								>
									<Icon name="pencil" className="size-3.5" />
								</button>
								<button
									type="button"
									title="Delete"
									aria-label={`Delete ${title}`}
									onClick={onDelete}
									className={action}
								>
									<Icon name="trash" className="size-3.5" />
								</button>
							</div>
						)}
					</div>
				);
			})}
			{children}
		</section>
	);
}
