import { type CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";
import { JSON_BODY_MAX, readBody } from "../body.ts";
import type { ChatDO, DeliverResult, RequestView } from "../chat/ChatDO.ts";
import { parseConfig } from "../config.ts";
import { type Audience, AUDIENCES, SEND_TOOL } from "../domain/approval.ts";
import { type JobRef, type LineUserId, parseJobRef } from "../domain/ids.ts";
import { ANSWER_BUTTONS_MAX, ANSWER_TEXT_MAX } from "../domain/types.ts";
import { zAgentButton } from "../schemas.ts";
import { D1Store } from "../store/d1.ts";
import { authenticate } from "./auth.ts";

// One send tool per kind of requester, so the owner can hold just one of them for
// confirmation in their agent. Which one a request needs is line2bot's call, not the
// agent's: see ChatDO.deliverAnswer.
const SEND_TITLE: Record<Audience, string> = {
	owner: "LINE にメッセージを送信（持ち主自身の依頼）",
	other: "LINE にメッセージを送信（ほかの人の依頼）",
};
const SEND_DESCRIPTION: Record<Audience, string> = {
	owner:
		"LINE にメッセージを送信する（書き込み）。持ち主自身が出した line2bot の依頼への回答を、依頼が来た LINE のトークに送る。" +
		`依頼者が持ち主でない依頼にこのツールを使うと line2bot が拒否するので、その依頼には ${SEND_TOOL.other} を使う。依頼ごとに最初の1回だけが届く。` +
		" Sends a message to LINE (write): posts the answer to a line2bot request that the owner made themselves, in the LINE chat it came from." +
		` line2bot rejects it for a request made by anyone else; use ${SEND_TOOL.other} for those. Only the first call per request is delivered.`,
	other:
		"LINE にメッセージを送信する（書き込み）。持ち主以外の人が出した line2bot の依頼への回答を、依頼が来た LINE のトークに送る。" +
		`依頼者が持ち主自身の依頼にこのツールを使うと line2bot が拒否するので、その依頼には ${SEND_TOOL.owner} を使う。依頼ごとに最初の1回だけが届く。` +
		" Sends a message to LINE (write): posts the answer to a line2bot request made by somebody other than the owner, in the LINE chat it came from." +
		` line2bot rejects it for a request the owner made themselves; use ${SEND_TOOL.owner} for those. Only the first call per request is delivered.`,
};
const WRONG_TOOL: Record<Audience, string> = {
	owner:
		`この依頼の依頼者は持ち主ではないので、${SEND_TOOL.owner} では送れません。${SEND_TOOL.other} で同じ request_id にもう一度送ってください。回答はまだ送られていません。` +
		` This request was not made by the owner, so ${SEND_TOOL.owner} cannot send it. Call ${SEND_TOOL.other} with the same request_id. Nothing has been sent yet.`,
	other:
		`この依頼の依頼者は持ち主自身なので、${SEND_TOOL.other} では送れません。${SEND_TOOL.owner} で同じ request_id にもう一度送ってください。回答はまだ送られていません。` +
		` This request was made by the owner, so ${SEND_TOOL.other} cannot send it. Call ${SEND_TOOL.owner} with the same request_id. Nothing has been sent yet.`,
};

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
const listOutput = z.object({ requests: z.array(z.object({ request_id: z.string(), prompt: z.string(), created_at: z.string() })) });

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

	for (const audience of AUDIENCES) {
		server.registerTool(
			SEND_TOOL[audience],
			{
				description: SEND_DESCRIPTION[audience],
				inputSchema: replyInput,
				outputSchema: replyOutput,
				annotations: { title: SEND_TITLE[audience], readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
			},
			async ({ request_id, text, buttons }) => {
				const found = await locate(request_id);
				const outcome: DeliverResult = found
					? await found.stub.deliverAnswer(found.ref, principal, audience, { text, buttons: buttons ?? [] })
					: { status: "rejected", reason: "unknown_request" };
				// The agent reached for the tool meant for the other kind of requester.
				// Say which one this request needs: nothing has been sent or consumed, so
				// the same answer goes through on the next call.
				if (outcome.reason === "wrong_tool") return { isError: true, content: [{ type: "text", text: WRONG_TOOL[audience] }] };
				return result(outcome);
			},
		);
	}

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
		{
			description: "回答を待っている自分宛ての依頼（24時間以内）を古い順に返す（読み取りのみ）。",
			inputSchema: z.object({}),
			outputSchema: listOutput,
			annotations: { readOnlyHint: true },
		},
		async () => {
			const chats = await store.chatsWithJobsOf(principal, Date.now());
			const pending = (await Promise.all(chats.map((id) => chat(id).pendingRequests(principal)))).flat();
			pending.sort((a, b) => a.createdAt - b.createdAt);
			return result({ requests: pending.map((p) => ({ request_id: p.ref, prompt: p.prompt, created_at: new Date(p.createdAt).toISOString() })) });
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
	return createMcpHandler(() => mcpServer({ principal, store, chat })).fetch(capped);
}
