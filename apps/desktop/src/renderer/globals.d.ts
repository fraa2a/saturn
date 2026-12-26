import "react";

// Attributes of Chromium that React's types do not know yet.
declare module "react" {
	interface HTMLAttributes<T> {
		focusgroup?: string;
	}
	interface ButtonHTMLAttributes<T> {
		commandfor?: string;
		command?: string;
	}
	interface DialogHTMLAttributes<T> {
		closedby?: "any" | "closerequest" | "none";
	}
}
