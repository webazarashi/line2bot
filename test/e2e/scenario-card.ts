import { BOT_MENTION, lineGroupId, lineUserId, type Source, type WebhookEvent } from "./fake-line.ts";
import { answerOnPickup, check, linkGrok, mentions, type Ctx } from "./harness.ts";
import { waitFor } from "./http.ts";

/** Far enough ahead that the card always shows its year, whenever this runs. */
const SUMMARY = "予定を追加しました：忘年会 2099年12月19日（土）19:00〜21:00";

export default async function scenario(ctx: Ctx): Promise<void> {
	const { line, agent } = ctx;
	const settle = ctx.replyWindowMs + 4000;
	const [A, C] = [lineUserId(), lineUserId()];
	const G = lineGroupId();
	const inG = (userId: string): Source => ({ type: "group", groupId: G, userId });
	const replyTo = (event: WebhookEvent, label: string) => waitFor(label, () => line.delivered(event), settle);

	line.setGroup(G, "カードの試験", [A, C]);
	const follow = line.follow(A);
	await line.send([follow]);
	await replyTo(follow, "welcome after follow");
	const a = await linkGrok(ctx, A, "A");
	const join = line.join(G);
	await line.send([join]);
	await replyTo(join, "self-introduction after join");

	agent.script(a.routine, {
		delayMs: 300,
		text: "[C1] 当日はリマインドします",
		card: { type: "event", status: "created", title: "忘年会", start: "2099-12-19T19:00:00+09:00", end: "2099-12-19T21:00:00+09:00", location: "渋谷" },
	});
	const ask = line.text(inG(A), `${BOT_MENTION} 忘年会を入れて`);
	await line.send([ask]);
	const sentBy = (run: number) => () => agent.runsOf(a.routine)[run]?.mcp;
	const { answer } = await answerOnPickup(ctx, ask, inG(A), sentBy(0), "A's bot to answer with the event card");
	const [card] = answer.messages;
	check(card?.type === "flex" && card.altText === SUMMARY, `the answer came as ${JSON.stringify(card)}, want a Flex card with altText ${SUMMARY}`);
	check(mentions(answer, "[C1]") && mentions(answer, "渋谷"), `the card lacks the agent's words or the place: ${JSON.stringify(card)}`);
	check(card?.quoteToken === undefined, "a Flex card cannot quote, yet it carries a quoteToken");

	agent.script(a.routine, { delayMs: 300, text: "[C2] 渋谷駅のハチ公口から5分です" });
	const quoted = line.findSent(SUMMARY);
	check(quoted, "the card has no sentMessages id to quote");
	const quote = line.text(inG(C), "集合場所は？", { quotedMessageId: quoted.id });
	await line.send([quote]);
	const { answer: followUp } = await answerOnPickup(ctx, quote, inG(C), sentBy(1), "A's bot to answer C's quote of the card");
	check(mentions(followUp, "[C2]"), `C's quote of the card got ${JSON.stringify(followUp.messages)}, want the [C2] answer from A's bot`);
	check(agent.runsOf(a.routine)[1]?.prompt?.includes(`前回のあなたの回答: 「${SUMMARY}`), "the follow-up prompt does not carry the card's summary");
}
