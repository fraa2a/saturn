import "@fontsource-variable/onest";
import "@fontsource-variable/jetbrains-mono";
import "./styles/base.css";
import "./styles/frame.css";
import "./styles/conversation.css";
import "./styles/panel.css";
import "./styles/pages.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./ui/App.tsx";

createRoot(document.getElementById("root")!).render(
	<StrictMode>
		<App />
	</StrictMode>,
);
