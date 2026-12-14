import { handleApi } from "./api/routes.ts";
import { readBody, WEBHOOK_BODY_MAX } from "./body.ts";
import { parseConfig } from "./config.ts";
import { runCron } from "./cron.ts";
import type { ChatKey } from "./domain/ids.ts";
import { chatKeyOf, type InboundEvent, parseWebhook } from "./line/parse.ts";
import { verifySignature } from "./line/signature.ts";
import { handleMcp } from "./mcp/server.ts";
import { handleWatch, WATCH_PATH } from "./watch.ts";

export { ChatDO } from "./chat/ChatDO.ts";

async function handleWebhook(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
	const config = parseConfig(env);
	const signature = request.headers.get("x-line-signature");
	if (!signature) return new Response("invalid signature", { status: 401 });
	const raw = await readBody(request, WEBHOOK_BODY_MAX);
	if (!raw) return new Response("body too large", { status: 413 });
	if (!(await verifySignature(config.channelSecret, raw, signature))) {
		return new Response("invalid signature", { status: 401 });
	}
	const events = parseWebhook(new TextDecoder().decode(raw));
	if (!events) return new Response("invalid body", { status: 400 });
	const byChat = new Map<ChatKey, InboundEvent[]>();
	for (const ev of events) {
		const key = chatKeyOf(ev);
		byChat.set(key, [...(byChat.get(key) ?? []), ev]);
	}
	const results = await Promise.allSettled([...byChat].map(([key, evs]) => ctx.exports.ChatDO.getByName(key).ingest(key, evs)));
	const failed = results.filter((r) => r.status === "rejected");
	if (failed.length > 0) {
		console.error("ingest failed", failed.map((r) => r.reason));
		return new Response("ingest failed", { status: 500 });
	}
	return new Response("ok");
}

export default {
	async fetch(request, env, ctx): Promise<Response> {
		const { pathname } = new URL(request.url);
		if (pathname === "/webhook" && request.method === "POST") return handleWebhook(request, env, ctx);
		if (pathname === "/healthz" && request.method === "GET") return new Response("ok");
		if (pathname.startsWith(WATCH_PATH) && request.method === "GET") return handleWatch(request, env);
		if (pathname === "/mcp") return handleMcp(request, env, ctx);
		if (pathname.startsWith("/api/")) return handleApi(request, env, ctx);
		return new Response("Not Found", { status: 404 });
	},

	/**
	 * line2bot sends no mail and reads none. Mail to the old relay addresses (a reply from
	 * Muse, say) is refused unread, so the sender hears it went nowhere and nothing is kept.
	 */
	async email(message): Promise<void> {
		message.setReject("This address does not accept mail");
	},

	async scheduled(controller, env): Promise<void> {
		await runCron(env, controller.scheduledTime);
	},
} satisfies ExportedHandler<Env>;
