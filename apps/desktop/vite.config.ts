import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
	root: "src/renderer",
	publicDir: "../../resources",
	plugins: [react()],
	server: { host: "127.0.0.1", port: 5188, strictPort: true },
	build: { outDir: "../../dist/renderer", emptyOutDir: true, target: "chrome138", chunkSizeWarningLimit: 2000 },
});
