import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

export default defineConfig({
	plugins: [cloudflare()],
	oxc: { jsx: { runtime: "automatic", importSource: "preact" } },
	environments: {
		client: {
			build: {
				rollupOptions: {
					input: { lp: "index.html", app: "app/index.html" },
				},
			},
		},
	},
});
