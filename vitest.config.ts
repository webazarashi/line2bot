import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

const migrations = await readD1Migrations("./migrations");

const testBindings = {
	LINE_CHANNEL_SECRET: "test-channel-secret",
	LINE_CHANNEL_TOKEN: "test-channel-token",
	MINIAPP_CHANNEL_ID: "1234567890",
	CONNECTION_KEK: "test-connection-kek-0123456789",
	SESSION_KEY: "test-session-key-0123456789",
	RETENTION_MODE: "strict",
	REPLY_WINDOW_MS: "50000",
	LINE_API_BASE: "https://fake-line.test",
	LINE_LOGIN_BASE: "https://fake-line.test",
	PUBLIC_BASE_URL: "https://line2bot.test",
	GROK_WEBHOOK_HOSTS: "grok.test",
	MUSE_RELAY_URL: "https://relay.test/v1/hooks/custom",
	MUSE_RELAY_TOKEN: "test-relay-token",
	MUSE_RELAY_OWNER: "U000000000000000000000000000000ee",
};

export default defineConfig({
	test: {
		projects: [
			{
				test: { name: "unit", include: ["test/unit/**/*.test.ts"], environment: "node" },
			},
			{
				plugins: [
					cloudflareTest({
						config: true,
						remoteBindings: false,
						miniflare: { bindings: { ...testBindings, TEST_MIGRATIONS: migrations } },
					}),
				],
				test: { name: "workers", include: ["test/workers/**/*.test.ts"] },
			},
		],
	},
});
