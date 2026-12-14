import { BOT_MENTION, lineGroupId, lineUserId, type Source, type WebhookEvent } from "./fake-line.ts";
import { answerOnPickup, button, check, hasButton, linkGrok, mentions, PICKUP_LABEL, type Ctx, type GrokUser } from "./harness.ts";
import { waitFor } from "./http.ts";

export default async function scenario(ctx: Ctx): Promise<void> {
	const { line, agent } = ctx;
	const settle = ctx.replyWindowMs + 4000;
	const [A, B] = [lineUserId(), lineUserId()];
	const G = lineGroupId();
	const inG = (userId: string): Source => ({ type: "group", groupId: G, userId });
	const replyTo = (event: WebhookEvent, label: string) => waitFor(label, () => line.delivered(event), settle);
	const listsGroup = async (user: GrokUser) => {
		const groups: { groupId: string }[] = await ctx.app.call(user.session, "GET", "/api/groups");
		return groups.some((group) => group.groupId === G);
	};

	line.setGroup(G, "退出テスト", [A, B]);
	const follows = [line.follow(A), line.follow(B)];
	await line.send(follows);
	await Promise.all(follows.map((event) => replyTo(event, "welcome after follow")));
	const a = await linkGrok(ctx, A, "A");
	const b = await linkGrok(ctx, B, "B");
	const join = line.join(G);
	await line.send([join]);
	await replyTo(join, "self-introduction after join");

	agent.script(a.routine, { delayMs: 300, text: "[L1] 了解です" });
	const first = line.text(inG(A), `${BOT_MENTION} 予定を見て`);
	await line.send([first]);
	const sentBy = (run: number) => () => agent.runsOf(a.routine)[run]?.mcp;
	const { answer: firstAnswer } = await answerOnPickup(ctx, first, inG(A), sentBy(0), "A's bot to answer");
	check(mentions(firstAnswer, "[L1]"), "the only linked member's bot did not answer");
	const both = line.text(inG(B), `${BOT_MENTION} お店を探して`);
	await line.send([both]);
	button(await replyTo(both, "the chooser once A and B are linked"), "BのGrok Bot");
	check(await listsGroup(b), "B's GET /api/groups does not list the group B mentioned in");

	line.removeMember(G, B);
	await line.send([line.memberLeft(G, [B])]);
	await waitFor("B's link to be removed after memberLeft", async () => !(await listsGroup(b)), settle);
	check(await listsGroup(a), "memberLeft of B removed A's link too");
	agent.script(a.routine, { delayMs: 300, text: "[L2] AのGrok Botだけが答えます" });
	const afterLeft = line.text(inG(A), `${BOT_MENTION} もう一度`);
	await line.send([afterLeft]);
	const { ack: soloAck, answer: solo } = await answerOnPickup(ctx, afterLeft, inG(A), sentBy(1), "A's bot to answer after B left");
	check(!hasButton(soloAck, "BのGrok Bot"), `after B left, A's mention got ${JSON.stringify(soloAck.messages)}, want no chooser`);
	check(mentions(solo, "[L2]"), `after B left, [結果を見る] got ${JSON.stringify(solo.messages)}, want [L2]`);

	agent.script(a.routine, { delayMs: 5000, text: "[L3] 退出後に届いた回答" });
	const slow = line.text(inG(A), `${BOT_MENTION} ゆっくり調べて`);
	await line.send([slow]);
	button(await replyTo(slow, "the pending notice"), PICKUP_LABEL);
	line.removeGroup(G);
	await line.send([line.leave(G)]);
	const late = await waitFor("A's bot to call the send tool after leave", () => agent.runsOf(a.routine)[2]?.mcp, 15_000);
	check(late.status === "rejected", `the send tool after leave returned ${JSON.stringify(late)}, want rejected`);
	check(!line.findSent("[L3]"), "an answer reached the group after the bot left it");
	check(!(await listsGroup(a)), "A's GET /api/groups still lists the group after leave");
}
