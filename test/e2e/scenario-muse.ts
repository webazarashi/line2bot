import { SEND_TOOL } from "../../src/domain/types.ts";
import { callTool } from "./fake-agent.ts";
import { lineUserId, type ReplyCall, type Source, type WebhookEvent } from "./fake-line.ts";
import { botLabel, button, check, linkMuse, mentions, PICKUP_LABEL, RAW_LINE_ID, type Ctx } from "./harness.ts";
import { sleep, waitFor } from "./http.ts";

type Listed = { request_id: string; created_at: string; record: string };
type Routed = { messageId: string; outcome: "ok" | "exception"; rejectReason?: string };

const LIST_TOOL = "list_pending_requests";
const HOOK_POLL_MS = 300;

// A fake Muse does what the owner's prompt asks of the real one: its hook reads the watch
// URL and wakes the agent only for a request_id it has not seen; the agent then takes the
// records with list_pending_requests and answers each once with reply_to_line.
export default async function scenario(ctx: Ctx): Promise<void> {
	const { line } = ctx;
	const M = lineUserId();
	const dm: Source = { type: "user", userId: M };

	const follow = line.follow(M);
	await line.send([follow]);
	await waitFor("welcome after follow", () => line.delivered(follow), ctx.replyWindowMs + 4000);
	const { watchUrl, bearer } = await linkMuse(ctx, M, "M");

	const idle = await watch(watchUrl);
	check(idle.status === 200 && JSON.stringify(idle.body) === '{"pending":[]}', `the watch URL with nothing waiting answered ${idle.status} ${JSON.stringify(idle.body)}`);
	check(idle.cacheControl === "no-store", `the watch URL answered Cache-Control ${idle.cacheControl}, want no-store`);
	const stranger = await watch(`${ctx.worker}/w/${"a".repeat(32)}`);
	check(stranger.status === 404, `a watch key nobody holds answered ${stranger.status}, want 404`);

	const seen = new Set<string>();
	const ask = line.text(dm, "明日の予定は？");
	await line.send([ask]);
	const [first] = await hookWakes(watchUrl, seen);
	check(line.calls.some((call) => call.path === "/v2/bot/chat/loading/start" && call.body.includes(M)), "no loading animation for the 1:1 request");

	const records = await listPending(ctx, bearer);
	check(records.length === 1 && records[0]?.request_id === first, `${LIST_TOOL} listed ${JSON.stringify(records.map((r) => r.request_id))}, want [${first}]`);
	const record = records[0]?.record ?? "";
	for (const field of [`request_id: ${first}`, "場所: 持ち主との1対1のトーク", "依頼者区分: 持ち主", "> 依頼: 「明日の予定は？」"]) {
		check(record.split("\n").includes(field), `the record lacks "${field}": ${JSON.stringify(record)}`);
	}
	check(record.includes("権限範囲（持ち主以外からの依頼）: "), `the record lacks the permissions: ${JSON.stringify(record)}`);
	check(!RAW_LINE_ID.test(record), "the record handed to Muse contains a raw LINE ID");
	// A real Muse learns to answer with SEND_TOOL from its owner's rules and the tool's description, not from the record.
	check(!record.includes(SEND_TOOL), `the record names ${SEND_TOOL}, which Muse reads as a command: ${JSON.stringify(record)}`);

	await museAnswers(ctx, bearer, first, "[M1] 明日は10時から会議です。");
	await expectAnswer(ctx, ask, dm, "[M1]");
	const answered = await watch(watchUrl);
	check(JSON.stringify(answered.body) === '{"pending":[]}', `the watch URL still lists an answered request: ${JSON.stringify(answered.body)}`);

	const again = line.text(dm, "明後日は？");
	await line.send([again]);
	const [second] = await hookWakes(watchUrl, seen);
	check(second !== first, "the second request came back under the first request_id");
	const next = await listPending(ctx, bearer);
	check(next.length === 1 && next[0]?.request_id === second, `${LIST_TOOL} listed ${JSON.stringify(next.map((r) => r.request_id))}, want [${second}]`);
	check((next[0]?.record ?? "").includes("[M1]"), "the second record does not carry the first exchange");
	await museAnswers(ctx, bearer, second, "[M2] 明後日は空いています。");
	await expectAnswer(ctx, again, dm, "[M2]");

	// line2bot reads no mail: one to an old relay address is refused, not kept.
	const mail = await routeMail(ctx, "m-abcdefghijklmnop@line2bot.com", "[MAILREPLY] 明日は10時から会議です。");
	check(mail.outcome === "exception" || mail.rejectReason, `mail to an old relay address was accepted: ${JSON.stringify(mail)}`);
	check(!line.findSent("[MAILREPLY]"), "a mail reached LINE");
}

async function watch(url: string): Promise<{ status: number; body: unknown; cacheControl: string | null }> {
	const res = await fetch(url);
	const text = await res.text();
	return { status: res.status, body: res.headers.get("content-type")?.includes("json") ? JSON.parse(text) : text, cacheControl: res.headers.get("cache-control") };
}

/** The hook: read the watch URL until a request_id it has not seen shows up, and remember it. */
async function hookWakes(url: string, seen: Set<string>): Promise<string[]> {
	return waitFor(
		"the watch URL to list a new request",
		async () => {
			const { status, body } = await watch(url);
			check(status === 200, `the watch URL answered ${status}`);
			const pending = (body as { pending?: unknown }).pending;
			check(Array.isArray(pending) && Object.keys(body as object).join() === "pending", `the watch URL answered ${JSON.stringify(body)}, want only {"pending":[…]}`);
			const fresh = pending.map(String).filter((id) => !seen.has(id));
			for (const id of fresh) seen.add(id);
			if (fresh.length === 0) await sleep(HOOK_POLL_MS);
			return fresh.length > 0 ? fresh : undefined;
		},
		10_000,
	);
}

async function listPending(ctx: Ctx, bearer: string): Promise<Listed[]> {
	check(ctx.agent.mcpUrl, "no MCP url for the fake Muse");
	const outcome = await callTool(ctx.agent.mcpUrl, bearer, LIST_TOOL, {});
	check(outcome.error === null, `${LIST_TOOL} failed: ${outcome.error}`);
	const requests = (outcome.result as { structuredContent?: { requests?: Listed[] } } | null)?.structuredContent?.requests;
	check(Array.isArray(requests), `${LIST_TOOL} returned ${JSON.stringify(outcome.result)}`);
	return requests;
}

async function museAnswers(ctx: Ctx, bearer: string, requestId: string | undefined, text: string): Promise<void> {
	check(requestId, "the hook saw no request_id");
	check(ctx.agent.mcpUrl, "no MCP url for the fake Muse");
	const outcome = await callTool(ctx.agent.mcpUrl, bearer, SEND_TOOL, { request_id: requestId, text });
	check(outcome.status === "delivered" || outcome.status === "queued_for_pickup", `Muse's ${SEND_TOOL} answered ${JSON.stringify(outcome)}`);
}

async function expectAnswer(ctx: Ctx, ask: WebhookEvent, dm: Source, marker: string): Promise<void> {
	const { line } = ctx;
	const replied = await waitFor(`a reply carrying ${marker}`, () => line.delivered(ask), ctx.replyWindowMs + 4000);
	let shown: ReplyCall = replied;
	if (!mentions(replied, marker)) {
		const press = line.postback(dm, button(replied, PICKUP_LABEL).data);
		await line.send([press]);
		shown = await waitFor(`${marker} after [結果を見る]`, () => line.delivered(press), ctx.replyWindowMs + 4000);
	}
	const bubble = shown.messages.find((message) => JSON.stringify(message).includes(marker));
	check(bubble, `Muse's answer ${marker} never reached M: ${JSON.stringify(shown.messages)}`);
	check(bubble.sender?.name === botLabel("M", "Muse"), `Muse's answer has sender.name ${JSON.stringify(bubble.sender?.name)}, want ${botLabel("M", "Muse")}`);
	check(bubble.sender?.iconUrl?.endsWith("/icons/bot-muse.png"), `Muse's answer has sender.iconUrl ${JSON.stringify(bubble.sender?.iconUrl)}, want Muse's icon`);
}

async function routeMail(ctx: Ctx, to: string, text: string): Promise<Routed> {
	const res = await fetch(`${ctx.worker}/cdn-cgi/local/explorer/api/local/email/routing/send?worker=${ctx.workerName}`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ from: "someone@muse.ai", to: [to], subject: "Re: LINE受信データ", text }),
	});
	const body = (await res.json()) as { success: boolean; result: Routed };
	check(body.success, `Local Explorer email routing failed: ${JSON.stringify(body)}`);
	return body.result;
}
