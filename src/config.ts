import { z } from "zod";
import { type MuseRelay, parseMuseRelay } from "./agents/muse-relay.ts";
import { parseRetentionMode, type RetentionMode } from "./domain/retention.ts";

export type Config = {
	channelSecret: string;
	channelToken: string;
	miniappChannelId: string;
	connectionKek: string;
	sessionKey: string;
	retentionMode: RetentionMode;
	replyWindowMs: number;
	lineApiBase: string;
	lineLoginBase: string;
	publicBaseUrl: string;
	appUrl: string;
	grokWebhookHosts: readonly string[];
	/** Not in cloudflare.config.ts: a secret declared there is required at deploy, and this one is optional. */
	museRelay: MuseRelay | null;
};

const baseUrl = z
	.url({ protocol: /^https?$/ })
	.transform((s) => s.replace(/\/+$/, ""));

const lowercaseList = z
	.string()
	.transform((s) => s.split(",").flatMap((item) => (item.trim() ? [item.trim().toLowerCase()] : [])))
	.pipe(z.array(z.string()).min(1));

const envSchema = z.object({
	LINE_CHANNEL_SECRET: z.string().min(1),
	LINE_CHANNEL_TOKEN: z.string().min(1),
	MINIAPP_CHANNEL_ID: z.string().min(1),
	CONNECTION_KEK: z.string().min(16),
	SESSION_KEY: z.string().min(16),
	RETENTION_MODE: z.string().transform((s, ctx) => {
		const mode = parseRetentionMode(s);
		if (mode) return mode;
		ctx.addIssue({ code: "custom", message: "RETENTION_MODE must be strict or relaxed" });
		return z.NEVER;
	}),
	REPLY_WINDOW_MS: z.coerce.number().int().min(1000).max(55_000),
	LINE_API_BASE: baseUrl,
	LINE_LOGIN_BASE: baseUrl,
	PUBLIC_BASE_URL: baseUrl,
	GROK_WEBHOOK_HOSTS: lowercaseList,
	MINIAPP_LIFF_ID: z.string().regex(/^(\d+-[A-Za-z0-9]+)?$/),
});

export function parseConfig(env: Env): Config {
	const e = envSchema.parse(env);
	return {
		channelSecret: e.LINE_CHANNEL_SECRET,
		channelToken: e.LINE_CHANNEL_TOKEN,
		miniappChannelId: e.MINIAPP_CHANNEL_ID,
		connectionKek: e.CONNECTION_KEK,
		sessionKey: e.SESSION_KEY,
		retentionMode: e.RETENTION_MODE,
		replyWindowMs: e.REPLY_WINDOW_MS,
		lineApiBase: e.LINE_API_BASE,
		lineLoginBase: e.LINE_LOGIN_BASE,
		publicBaseUrl: e.PUBLIC_BASE_URL,
		appUrl: e.MINIAPP_LIFF_ID ? `https://miniapp.line.me/${e.MINIAPP_LIFF_ID}` : `${e.PUBLIC_BASE_URL}/app/`,
		grokWebhookHosts: e.GROK_WEBHOOK_HOSTS,
		museRelay: parseMuseRelay(env),
	};
}
