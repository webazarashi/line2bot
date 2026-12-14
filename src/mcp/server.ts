import { type CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";
import { JSON_BODY_MAX, readBody } from "../body.ts";
import type { AwaitingRecord, ChatDO, DeliverResult, RequestView } from "../chat/ChatDO.ts";
import { parseConfig } from "../config.ts";
import { type JobRef, type LineUserId, parseJobRef } from "../domain/ids.ts";
import { ANSWER_BUTTONS_MAX, ANSWER_TEXT_MAX, SEND_TOOL } from "../domain/types.ts";
import { zAgentButton } from "../schemas.ts";
import { D1Store } from "../store/d1.ts";
import { authenticate } from "./auth.ts";

// The one way an answer reaches LINE. The owner allows it outright in their agent, so
// nothing here waits on a confirmation; who asked is already settled in the prompt.
const SEND_TITLE = "LINE にメッセージを送信";
// Muse takes no instructions from the record it reads, so the tool's own description is
// where it learns which request_id an answer goes to.
const SEND_DESCRIPTION =
	"LINE にメッセージを送信する（書き込み）。line2bot の依頼への回答を、依頼が来た LINE のトークに送る。" +
	"request_id は、Webhook で届いた request_id か、list_pending_requests か get_request で受け取った依頼の request_id。依頼ごとに最初の1回だけが届く。" +
	" Sends a message to LINE (write): posts the answer to a line2bot request in the LINE chat it came from." +
	" The request_id comes from the webhook, or from a request read with list_pending_requests or get_request. Only the first call per request is delivered.";
const LIST_DESCRIPTION =
	"回答を待っている自分宛ての line2bot の依頼を、古い順に最大20件返す（読み取りのみ）。" +
	"record は LINE から受信したデータの記録で、request_id・場所・依頼者区分・権限範囲・LINE の本文が書かれている。1件ずつ reply_to_line で答える。" +
	" Lists the line2bot requests still waiting for your answer, oldest first, up to 20 (read-only). Each record holds the request_id," +
	" where it came from, who asked, what they may reach and the LINE text. Answer each one with reply_to_line.";

const requestId = z.string().length(26).describe("line2bot の依頼に書かれた request_id");
const jobStates = z.enum(["selecting", "dispatching", "waiting", "ready", "delivered", "failed", "expired"]);

const replyInput = z.object({
	request_id: requestId,
	text: z.string().min(1).max(ANSWER_TEXT_MAX).describe("LINE に返す回答"),
	buttons: z.array(zAgentButton).max(ANSWER_BUTTONS_MAX).optional().describe("選択肢。押されると同じ持ち主の bot への新しい依頼になる"),
});
const replyOutput = z.object({ status: z.enum(["delivered", "queued_for_pickup", "duplicate", "rejected"]), reason: z.string().optional() });
const getInput = z.object({ request_id: requestId });
const getOutput = z.object({ prompt: z.string().nullable(), state: jobStates });
const listOutput = z.object({ requests: z.array(z.object({ request_id: z.string(), created_at: z.string(), record: z.string() })) });

type ChatStub = DurableObjectStub<ChatDO>;
type ToolDeps = { principal: LineUserId; store: D1Store; chat: (chatId: string) => ChatStub };

function result(value: Record<string, unknown>): CallToolResult {
	return { structuredContent: value, content: [{ type: "text", text: JSON.stringify(value) }] };
}

function mcpServer({ principal, store, chat }: ToolDeps): McpServer {
	const locate = async (requestId: string): Promise<{ ref: JobRef; stub: ChatStub } | null> => {
		const ref = parseJobRef(requestId);
		const target = ref ? await store.getJobRef(ref, Date.now()) : null;
		return ref && target ? { ref, stub: chat(target.chatId) } : null;
	};
	const server = new McpServer({ name: "line2bot", version: "1.0.0" });

	server.registerTool(
		SEND_TOOL,
		{
			description: SEND_DESCRIPTION,
			inputSchema: replyInput,
			outputSchema: replyOutput,
			annotations: { title: SEND_TITLE, readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
		},
		async ({ request_id, text, buttons }) => {
			const found = await locate(request_id);
			const outcome: DeliverResult = found
				? await found.stub.deliverAnswer(found.ref, principal, { text, buttons: buttons ?? [] })
				: { status: "rejected", reason: "unknown_request" };
			return result(outcome);
		},
	);

	server.registerTool(
		"get_request",
		{ description: "line2bot の依頼の本文と状態を読む（読み取りのみ）。", inputSchema: getInput, outputSchema: getOutput, annotations: { readOnlyHint: true } },
		async ({ request_id }) => {
			const found = await locate(request_id);
			const view: RequestView | null = found ? await found.stub.readRequest(found.ref, principal) : null;
			if (!view) return { isError: true, content: [{ type: "text", text: "unknown request_id" }] };
			return result(view);
		},
	);

	server.registerTool(
		"list_pending_requests",
		{ description: LIST_DESCRIPTION, inputSchema: z.object({}), outputSchema: listOutput, annotations: { readOnlyHint: true } },
		async () => {
			const awaiting = await store.awaitingRefsOf(principal, Date.now());
			const byChat = Map.groupBy(awaiting, (target) => target.chatId);
			const listed = await Promise.all([...byChat].map(([chatId, targets]) => chat(chatId).awaitingRecords(targets.map((t) => t.ref), principal)));
			const records: AwaitingRecord[] = listed.flat().sort((a, b) => a.createdAt - b.createdAt || a.ref.localeCompare(b.ref));
			return result({ requests: records.map((r) => ({ request_id: r.ref, created_at: new Date(r.createdAt).toISOString(), record: r.record })) });
		},
	);

	return server;
}

export async function handleMcp(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
	const principal = await authenticate(request, env);
	if (!principal) return new Response("Unauthorized", { status: 401, headers: { "WWW-Authenticate": 'Bearer realm="line2bot"' } });
	let capped = request;
	if (request.body) {
		const body = await readBody(request, JSON_BODY_MAX);
		if (!body) return new Response("body too large", { status: 413 });
		capped = new Request(request, { body });
	}
	const store = new D1Store(env.DB, parseConfig(env));
	const chat = (chatId: string) => ctx.exports.ChatDO.get(ctx.exports.ChatDO.idFromString(chatId));
	// Any Origin: the agents call from their own servers and some (Muse) send one. The
	// library's default refuses every Origin but localhost with a 403, which guards a local
	// server against a browser page; here the Bearer key is the only credential and no
	// browser holds it, so the Origin proves nothing either way.
	return createMcpHandler(() => mcpServer({ principal, store, chat }), { allowedOriginHostnames: "*" }).fetch(capped);
}
