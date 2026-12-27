/** An icon of Humbleicons (humbleicons.com, MIT), drawn from the one file that holds them all. */

import sprite from "humbleicons/humbleicons.svg";

export type IconName =
	| "activity"
	| "adjustments"
	| "arrow-down"
	| "arrow-join"
	| "arrow-left"
	| "arrow-right"
	| "arrow-up"
	| "at-symbol"
	| "book-open"
	| "bulb"
	| "chat"
	| "check"
	| "chevron-down"
	| "chevron-right"
	| "clock"
	| "code"
	| "cog"
	| "columns-one-two-thirds"
	| "document"
	| "document-add"
	| "dots-vertical"
	| "download"
	| "duplicate"
	| "exclamation-triangle"
	| "external-link"
	| "flash"
	| "folder"
	| "folder-open"
	| "globe"
	| "image"
	| "logout"
	| "package"
	| "pencil"
	| "plus"
	| "prompt"
	| "refresh"
	| "restart"
	| "search"
	| "shield"
	| "spinner-earring"
	| "spinner-planet"
	| "times"
	| "trash"
	| "user-asking"
	| "view-list";

interface IconProps {
	name: IconName;
	size?: number;
	className?: string;
}

export function Icon({ name, size = 16, className = "" }: IconProps) {
	return (
		<svg className={`icon ${className}`} width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
			<use href={`${sprite}#${name}`} />
		</svg>
	);
}
