import { randomBytes } from "node:crypto";
import { SEND_TOOL } from "../../src/domain/approval.ts";
import { callTool } from "./fake-agent.ts";
import { lineUserId, type ReplyCall, type Source, type WebhookEvent } from "./fake-line.ts";
import { botLabel, button, check, linkMuse, mentions, PICKUP_LABEL, RAW_LINE_ID, type Ctx } from "./harness.ts";
import { waitFor } from "./http.ts";

type SentMail = { messageId: string; from: string; to: string[]; replyTo?: string; subject: string; text?: string; headers?: Record<string, string> };
type Routed = { messageId: string; outcome: "ok" | "exception"; rejectReason?: string };
type Mail = { from: string; to: string; subject: string; text: string; dmarc: "pass" | "fail"; headers?: Record<string, string> };

const THREAD_SUBJECT = /^\[line2bot:[a-z2-7]{8}\] LINE からの依頼$/;

export default async function scenario(ctx: Ctx): Promise<void> {
	const { line } = ctx;
	const M = lineUserId();
	const museAddress = `m${randomBytes(4).toString("hex")}@muse.ai`;
	const dm: Source = { type: "user", userId: M };

	const follow = line.follow(M);
	await line.send([follow]);
	await waitFor("welcome after follow", () => line.delivered(follow), ctx.replyWindowMs + 4000);
	const { session, relayAddress, bearer: museBearer } = await linkMuse(ctx, M, "M", museAddress);

	const verification = await routeMail(ctx, {
		from: "noreply@muse.ai",
		to: relayAddress,
		subject: "Museメール認証コードは******です",
		text: "Muse Mail で送信元アドレスを追加するための認証コードです。\n\n482913\n\nこのコードの有効期限は15分です。",
		dmarc: "pass",
	});
	check(accepted(verification), `the verification mail was refused: ${JSON.stringify(verification)}`);
	const forged = await routeMail(ctx, { from: "noreply@muse.ai", to: relayAddress, subject: "Museメール認証コードは******です", text: "111111", dmarc: "fail" });
	check(accepted(forged), `a verification mail failing DMARC was bounced, want silently dropped: ${JSON.stringify(forged)}`);
	const inbox = await ctx.app.call(session, "GET", "/api/me/relay-inbox");
	check(inbox?.code === "482913", `GET /api/me/relay-inbox shows ${JSON.stringify(inbox)}, want the code 482913`);
	check(Object.keys(inbox).sort().join() === "code,receivedAt", `GET /api/me/relay-inbox returns more than the code: ${JSON.stringify(inbox)}`);

	const ask = line.text(dm, "明日の予定は？");
	await line.send([ask]);
	const wake = await waitFor("the wake-up mail to Muse", () => sentMailTo(ctx, museAddress, []), 10_000);
	const first = await sentMail(ctx, wake.messageId);
	check(line.calls.some((call) => call.path === "/v2/bot/chat/loading/start" && call.body.includes(M)), "no loading animation for the 1:1 request");
	check(first.from.toLowerCase() === relayAddress.toLowerCase(), `the wake-up mail came from ${first.from}, want the relay address ${relayAddress}`);
	check(first.replyTo === undefined, `the wake-up mail has Reply-To ${first.replyTo}, want none`);
	check(THREAD_SUBJECT.test(first.subject), `the wake-up mail subject is ${JSON.stringify(first.subject)}, want "[line2bot:<tag>] LINE からの依頼"`);
	check(header(first, "in-reply-to") === undefined, `the first wake-up mail already replies to ${header(first, "in-reply-to")}`);
	check(!RAW_LINE_ID.test(`${first.subject}\n${first.text ?? ""}`), "the wake-up mail to Muse contains a raw LINE ID");

	await museAnswers(ctx, museBearer, first, "[M1] 明日は10時から会議です。");
	await expectAnswer(ctx, ask, dm, "[M1]");

	const mailReply = await routeMail(ctx, {
		from: museAddress,
		to: relayAddress,
		subject: `Re: ${first.subject}`,
		text: "[MAILREPLY] 明日は10時から会議です。\n\nOn Wed, line2bot wrote:\n> 明日の予定は？",
		dmarc: "pass",
		headers: { "In-Reply-To": `<${bare(wake.messageId)}>` },
	});
	check(accepted(mailReply), `Muse's mail reply was bounced, want silently dropped: ${JSON.stringify(mailReply)}`);
	const after = await ctx.app.call(session, "GET", "/api/me/relay-inbox");
	check(after?.code === "482913" && !JSON.stringify(after).includes("MAILREPLY"), `the mail reply changed the relay inbox: ${JSON.stringify(after)}`);

	const again = line.text(dm, "明後日は？");
	await line.send([again]);
	const wake2 = await waitFor("the second wake-up mail to Muse", () => sentMailTo(ctx, museAddress, [wake.messageId]), 10_000);
	const second = await sentMail(ctx, wake2.messageId);
	check(second.subject === first.subject, `the second wake-up mail has subject ${JSON.stringify(second.subject)}, want the thread's ${JSON.stringify(first.subject)}`);
	check(bare(header(second, "in-reply-to")) === bare(wake.messageId), `the second wake-up mail has In-Reply-To ${header(second, "in-reply-to")}, want ${wake.messageId}`);
	check(bare(header(second, "references")) === bare(wake.messageId), `the second wake-up mail has References ${header(second, "references")}, want ${wake.messageId}`);
	check(second.replyTo === undefined, `the second wake-up mail has Reply-To ${second.replyTo}, want none`);
	check((second.text ?? "").includes("> 依頼: 「明日の予定は？」") && (second.text ?? "").includes("[M1]"), "the second wake-up mail does not carry the first exchange");

	await museAnswers(ctx, museBearer, second, "[M2] 明後日は空いています。");
	await expectAnswer(ctx, again, dm, "[M2]");

	check(!line.findSent("[MAILREPLY]"), "Muse's mail reply reached LINE");
}

const SEND_TOOL_IN_MAIL = /reply_to_line_asked_by_\w+/;

function accepted(routed: Routed): boolean {
	return routed.outcome === "ok" && !routed.rejectReason;
}

async function museAnswers(ctx: Ctx, bearer: string, mail: SentMail, text: string): Promise<void> {
	const requestId = /request_id: "([^"]+)"/.exec(mail.text ?? "")?.[1];
	check(requestId, `the wake-up mail carries no request_id: ${JSON.stringify(mail.text)}`);
	check(ctx.agent.mcpUrl, "no MCP url for the fake Muse");
	// M asked, so the mail must name the owner tool. Reading it out of the mail is the
	// same thing a real Muse does with the prompt it was woken with.
	const tool = SEND_TOOL_IN_MAIL.exec(mail.text ?? "")?.[0];
	check(tool === SEND_TOOL.owner, `the wake-up mail names ${tool}, want ${SEND_TOOL.owner}`);
	const outcome = await callTool(ctx.agent.mcpUrl, bearer, tool, { request_id: requestId, text });
	check(outcome.status === "delivered" || outcome.status === "queued_for_pickup", `Muse's ${tool} answered ${JSON.stringify(outcome)}`);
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
	check(bubble.sender?.name === botLabel("M"), `Muse's answer has sender.name ${JSON.stringify(bubble.sender?.name)}, want ${botLabel("M")}`);
}

function header(mail: SentMail, name: string): string | undefined {
	return Object.entries(mail.headers ?? {}).find(([key]) => key.toLowerCase() === name)?.[1];
}

function bare(messageId: string | undefined): string {
	return (messageId ?? "").trim().replace(/^<|>$/g, "");
}

async function routeMail(ctx: Ctx, mail: Mail): Promise<Routed> {
	const domain = mail.from.split("@")[1];
	const res = await fetch(`${explorer(ctx)}/email/routing/send?worker=${ctx.workerName}`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({
			from: mail.from,
			to: [mail.to],
			subject: mail.subject,
			text: mail.text,
			headers: {
				"Authentication-Results": `mx.cloudflare.net; dkim=${mail.dmarc} header.d=${domain}; spf=${mail.dmarc} smtp.mailfrom=${domain}; dmarc=${mail.dmarc} header.from=${domain}`,
				...mail.headers,
			},
		}),
	});
	const body = (await res.json()) as { success: boolean; result: Routed };
	check(body.success, `Local Explorer email routing failed: ${JSON.stringify(body)}`);
	return body.result;
}

async function sentMailTo(ctx: Ctx, address: string, seen: string[]): Promise<SentMail | undefined> {
	let cursor = "";
	for (;;) {
		const res = await fetch(`${explorer(ctx)}/email/sending?worker=${ctx.workerName}&per_page=100${cursor && `&cursor=${encodeURIComponent(cursor)}`}`);
		const body = (await res.json()) as { result: SentMail[]; result_info?: { cursor?: string; has_more?: boolean } };
		const found = body.result.find((mail) => mail.to.includes(address) && !seen.includes(mail.messageId));
		if (found) return found;
		if (!body.result_info?.has_more || !body.result_info.cursor) return undefined;
		cursor = body.result_info.cursor;
	}
}

async function sentMail(ctx: Ctx, messageId: string): Promise<SentMail> {
	const res = await fetch(`${explorer(ctx)}/email/sending?worker=${ctx.workerName}&email_id=${encodeURIComponent(messageId)}`);
	return ((await res.json()) as { result: SentMail }).result;
}

function explorer(ctx: Ctx): string {
	return `${ctx.worker}/cdn-cgi/local/explorer/api/local`;
}
