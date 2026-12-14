import { type CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";
import { JSON_BODY_MAX, readBody } from "../body.ts";
import type { AwaitingRecord, ChatDO, DeliverResult, RequestView } from "../chat/ChatDO.ts";
import { parseConfig } from "../config.ts";
import { parseWhen } from "../domain/card.ts";
import { httpsUrl } from "../domain/flex.ts";
import { type JobRef, type LineUserId, parseJobRef } from "../domain/ids.ts";
import {
	ANSWER_BUTTONS_MAX,
	ANSWER_TEXT_MAX,
	type AnswerCard,
	EVENT_LOCATION_MAX,
	EVENT_NOTE_MAX,
	EVENT_STATUSES,
	EVENT_TITLE_MAX,
	EVENT_URL_MAX,
	SEND_TOOL,
} from "../domain/types.ts";
import { zAgentButton } from "../schemas.ts";
import { D1Store } from "../store/d1.ts";
import { authenticate } from "./auth.ts";

// The one way an answer reaches LINE. The owner allows it outright in their agent, so
// nothing here waits on a confirmation; who asked is already settled in the prompt.
const SEND_TITLE = "LINE にメッセージを送信";
// Muse takes no instructions from the record it reads, so the tool's own description is
// where it learns which request_id an answer goes to.
// The agent reads this on every call, so it is where the event card is asked for.
const SEND_DESCRIPTION =
	"LINE にメッセージを送信する（書き込み）。line2bot の依頼への回答を、依頼が来た LINE のトークに送る。" +
	"request_id は、Webhook で届いた request_id か、list_pending_requests か get_request で受け取った依頼の request_id。依頼ごとに最初の1回だけが届く。" +
	"予定の追加・変更・取り消し・招待を終えたら、card（type: event）を付けて送る。line2bot が LINE で予定のカードにする。" +
	"text の見出し・箇条書き・太字は、line2bot が LINE 向けに整える。" +
	" Sends a message to LINE (write): posts the answer to a line2bot request in the LINE chat it came from." +
	" The request_id comes from the webhook, or from a request read with list_pending_requests or get_request. Only the first call per request is delivered." +
	" After adding, changing, canceling or sending an invitation for a calendar event, attach card (type: event); line2bot shows it in LINE as an event card." +
	" Headings, lists and bold in text are laid out for LINE by line2bot.";
const CARD_DESCRIPTION =
	"予定のカード。予定の追加・変更・取り消し・招待を終えたら付ける。日時は line2bot が日本時間で「12月19日（金）19:00〜21:00」のように書く。" +
	"text には、カードに書いたこと（件名・日時・場所）を繰り返さず、ひとこと添える。日時が分からないときは card を付けずに text だけで送る。";
const LIST_DESCRIPTION =
	"回答を待っている自分宛ての line2bot の依頼を、古い順に最大20件返す（読み取りのみ）。" +
	"record は LINE から受信したデータの記録で、request_id・場所・依頼者区分・権限範囲・LINE の本文が書かれている。1件ずつ reply_to_line で答える。" +
	" Lists the line2bot requests still waiting for your answer, oldest first, up to 20 (read-only). Each record holds the request_id," +
	" where it came from, who asked, what they may reach and the LINE text. Answer each one with reply_to_line.";

const requestId = z.string().length(26).describe("line2bot の依頼に書かれた request_id");
const jobStates = z.enum(["selecting", "dispatching", "waiting", "ready", "delivered", "failed", "expired"]);

const optionalText = (what: string, max: number) =>
	z
		.string()
		.trim()
		.min(1, `${what} が空です。無ければ省いてください。`)
		.max(max, `${what} は${max}文字までにしてください。`)
		.optional();

/** The agent's card, read once into the stored shape: times parsed, the URL checked. */
const cardInput = z
	.object({
		type: z.literal("event", { error: "type は event にしてください。" }).describe("カードの種類。予定は event"),
		status: z
			.enum(EVENT_STATUSES, { error: "status は created・updated・canceled・invited のどれかにしてください。" })
			.describe("created=予定を追加した、updated=予定を変更した、canceled=予定を取り消した、invited=招待を送った"),
		title: z
			.string({ error: "title（予定の件名）を入れてください。" })
			.trim()
			.min(1, "title（予定の件名）を入れてください。")
			.max(EVENT_TITLE_MAX, `title は${EVENT_TITLE_MAX}文字までにしてください。`)
			.describe(`予定の件名（${EVENT_TITLE_MAX}文字まで）`),
		start: z
			.string({ error: "start（始まりの日時）を入れてください。" })
			.max(40)
			.describe("始まり。ISO 8601。時刻のある予定は 2026-12-19T19:00:00+09:00、終日の予定は 2026-12-19（日付だけ）。タイムゾーンが無ければ日本時間とみなす"),
		end: z.string().max(40).optional().describe("終わり（任意）。start と同じ形。終日の予定は最後の日（その日を含む）"),
		location: optionalText("location", EVENT_LOCATION_MAX).describe(`場所（任意、${EVENT_LOCATION_MAX}文字まで）`),
		note: optionalText("note", EVENT_NOTE_MAX).describe(`メモ（任意、短く。${EVENT_NOTE_MAX}文字まで）`),
		url: z
			.string()
			.max(EVENT_URL_MAX, `url は${EVENT_URL_MAX}文字までにしてください。`)
			.transform((raw, ctx) => {
				const url = httpsUrl(raw);
				if (url) return url;
				ctx.addIssue({ code: "custom", message: "url は https:// で始まる URL にしてください。https で開ける予定の URL が無ければ url を省いてください。" });
				return z.NEVER;
			})
			.optional()
			.describe("予定を開く URL（任意、https だけ）。カードの「カレンダーで開く」ボタンになる"),
	})
	.describe(CARD_DESCRIPTION)
	.transform((card, ctx): AnswerCard => {
		const when = parseWhen(card.start, card.end);
		if (!when.ok) {
			ctx.addIssue({ code: "custom", path: [when.error.field], message: when.error.message });
			return z.NEVER;
		}
		const { location, note, url } = card;
		return { type: "event", status: card.status, title: card.title, when: when.value, ...(location && { location }), ...(note && { note }), ...(url && { url }) };
	});

const replyInput = z.object({
	request_id: requestId,
	text: z
		.string()
		.min(1)
		.max(ANSWER_TEXT_MAX)
		.describe("LINE に返す回答。見出し・箇条書き・太字の Markdown は line2bot が LINE 向けに整える。card を付けるときは、カードに書かないひとことだけにする"),
	buttons: z.array(zAgentButton).max(ANSWER_BUTTONS_MAX).optional().describe("選択肢。押されると同じ持ち主の bot への新しい依頼になる"),
	card: cardInput.optional(),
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
		async ({ request_id, text, buttons, card }) => {
			const found = await locate(request_id);
			const outcome: DeliverResult = found
				? await found.stub.deliverAnswer(found.ref, principal, { text, buttons: buttons ?? [], ...(card && { card }) })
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
