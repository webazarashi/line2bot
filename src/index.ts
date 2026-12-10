import { handleApi } from "./api/routes.ts";
import { readBody, WEBHOOK_BODY_MAX } from "./body.ts";
import { parseConfig } from "./config.ts";
import { runCron } from "./cron.ts";
import type { ChatKey } from "./domain/ids.ts";
import { handleEmail } from "./email/inbound.ts";
import { chatKeyOf, type InboundEvent, parseWebhook } from "./line/parse.ts";
import { verifySignature } from "./line/signature.ts";
import { handleMcp } from "./mcp/server.ts";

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
		if (pathname === "/mcp") return handleMcp(request, env, ctx);
		if (pathname.startsWith("/api/")) return handleApi(request, env, ctx);
		return new Response("Not Found", { status: 404 });
	},

	async email(message, env): Promise<void> {
		await handleEmail(message, env);
	},

	async scheduled(controller, env): Promise<void> {
		await runCron(env, controller.scheduledTime);
	},
} satisfies ExportedHandler<Env>;
