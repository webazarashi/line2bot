import { bindings, defineConfig, exports, triggers } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

declare const process: { env: Record<string, string | undefined> };

function text(name: string, fallback: string) {
	return bindings.text(process.env[name] ?? fallback);
}

// Deploying needs two ids from the environment, so that no account of ours sits
// in this file: CLOUDFLARE_ACCOUNT_ID (which `cf` itself also reads for commands
// that take an account) and D1_DATABASE_ID. Local runs (`pnpm run dev`,
// `pnpm run e2e`, `pnpm run db:migrate:local`) need neither, and keep their own D1
// under LOCAL_D1_ID.
const LOCAL_D1_ID = "00000000-0000-4000-8000-000000000000";

export default defineConfig(() => ({
	accountId: process.env.CLOUDFLARE_ACCOUNT_ID,
	worker: {
		name: "line2chat",
		compatibilityDate: "2026-11-25",
		compatibilityFlags: ["nodejs_compat"],
		entrypoint,
		domains: ["line2bot.com"],
		triggers: [triggers.scheduled({ schedule: "0 * * * *" }), triggers.email({ addresses: ["*@line2bot.com"] })],
		exports: { ChatDO: exports.durableObject({ storage: "sqlite" }) },
		env: {
			ASSETS: bindings.assets(),
			DB: bindings.d1({ name: "line2chat", id: process.env.D1_DATABASE_ID ?? LOCAL_D1_ID }),
			EMAIL: bindings.sendEmail(),
			LINE_CHANNEL_SECRET: bindings.secret(),
			LINE_CHANNEL_TOKEN: bindings.secret(),
			MINIAPP_CHANNEL_ID: bindings.secret(),
			CONNECTION_KEK: bindings.secret(),
			SESSION_KEY: bindings.secret(),
			RETENTION_MODE: text("RETENTION_MODE", "strict"),
			REPLY_WINDOW_MS: text("REPLY_WINDOW_MS", "50000"),
			LINE_API_BASE: text("LINE_API_BASE", "https://api.line.me"),
			LINE_LOGIN_BASE: text("LINE_LOGIN_BASE", "https://api.line.me"),
			PUBLIC_BASE_URL: text("PUBLIC_BASE_URL", "https://line2bot.com"),
			MAIL_DOMAIN: text("MAIL_DOMAIN", "line2bot.com"),
			GROK_WEBHOOK_HOSTS: text("GROK_WEBHOOK_HOSTS", "api2.cursor.sh"),
			MUSE_MAIL_DOMAINS: text("MUSE_MAIL_DOMAINS", "muse.ai,meta.com"),
			MINIAPP_LIFF_ID: text("VITE_LIFF_ID", ""),
		},
	},
}));
