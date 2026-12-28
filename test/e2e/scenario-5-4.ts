import { SEND_TOOL } from "../../src/domain/types.ts";
import { callTool } from "./fake-agent.ts";
import { BOT_MENTION, lineGroupId, lineUserId, type Source, type WebhookEvent } from "./fake-line.ts";
import { answerOnPickup, button, check, GROUP_ACK, linkGrok, mentions, PICKUP_LABEL, type Ctx } from "./harness.ts";
import { sleep, waitFor } from "./http.ts";

export default async function scenario(ctx: Ctx): Promise<void> {
	const { line, agent } = ctx;
	const settle = ctx.replyWindowMs + 4000;
	const [A, B, C] = [lineUserId(), lineUserId(), lineUserId()];
	const G = lineGroupId();
	const inG = (userId: string): Source => ({ type: "group", groupId: G, userId });
	const replyTo = (event: WebhookEvent, label: string) => waitFor(label, () => line.delivered(event), settle);

	const forged = await line.post(JSON.stringify({ destination: line.options.botUserId, events: [] }), "bm90LWEtc2lnbmF0dXJl");
	check(forged.status >= 400 && forged.status < 500, `a webhook with a wrong signature answered ${forged.status}, want 4xx`);

	line.setGroup(G, "飲み会", [A, B, C]);
	const follows = [line.follow(A), line.follow(B)];
	await line.send(follows);
	await Promise.all(follows.map((event) => replyTo(event, "welcome after follow")));
	const a = await linkGrok(ctx, A, "A");
	const b = await linkGrok(ctx, B, "B");
	const join = line.join(G);
	await line.send([join]);
	await replyTo(join, "self-introduction after join");

	agent.script(a.routine, {
		delayMs: 300,
		text: "[A1] 来週の候補日です。投票してください",
		buttons: [
			{ label: "12/18(金)", value: "fri" },
			{ label: "12/19(土)", value: "sat" },
		],
	});
	const ask = line.text(inG(A), `${BOT_MENTION} 来週の飲み会、日程調整して`);
	await line.send([ask]);
	const sentBy = (run: number) => () => agent.runsOf(a.routine)[run]?.mcp;
	const { ack: askAck, answer: proposal } = await answerOnPickup(ctx, ask, inG(A), sentBy(0), "A's mention");
	check(mentions(askAck, "AのGrok Bot"), `the acknowledgement does not name AのGrok Bot: ${JSON.stringify(askAck.messages)}`);
	check(mentions(proposal, "[A1]"), `A's mention got ${JSON.stringify(proposal.messages)}, want the [A1] answer`);
	check(agent.runsOf(a.routine)[0]?.prompt?.includes("この依頼の依頼者は持ち主自身です。"), "A asked, so the prompt must say the requester is the owner");
	const friday = button(proposal, "12/18(金)");

	agent.script(a.routine, { delayMs: 300, text: "[A2] 金曜に1票入りました" });
	const vote = line.postback(inG(B), friday.data);
	await line.send([vote]);
	const { answer: tally } = await answerOnPickup(ctx, vote, inG(B), sentBy(1), "B's vote");
	check(mentions(tally, "[A2]"), `B's vote got ${JSON.stringify(tally.messages)}, want the [A2] answer from A's bot`);
	check(agent.runsOf(a.routine)[1]?.prompt?.includes("fri"), "the vote request to A's bot does not carry the button value");

	agent.script(a.routine, { delayMs: 300, text: "[A3] 金曜を外して集計し直します" });
	const quoted = line.findSent("[A1]");
	check(quoted, "the [A1] answer has no sentMessages id to quote");
	const quote = line.text(inG(C), "金曜は無理", { quotedMessageId: quoted.id });
	await line.send([quote]);
	const { ack: quoteAck, answer: followUp } = await answerOnPickup(ctx, quote, inG(C), sentBy(2), "C's quote");
	check(mentions(followUp, "[A3]"), `C's quote got ${JSON.stringify(followUp.messages)}, want the [A3] answer from A's bot`);
	check(agent.runsOf(a.routine)[2]?.prompt?.includes("[A1]"), "the quote request to A's bot does not carry the quoted answer");
	check(agent.runsOf(b.routine).length === 0, "B's bot was woken before B mentioned the bot in the group");

	const runsBeforeChooser = agent.runs.length;
	const shops = line.text(inG(B), `${BOT_MENTION} お店も探して`);
	await line.send([shops]);
	const chooser = await replyTo(shops, "the 誰の AI で答える？ chooser");
	const pickA = button(chooser, "AのGrok Bot");
	button(chooser, "BのGrok Bot");
	check(agent.runs.length === runsBeforeChooser, "a chooser reply must not wake any agent");

	const strangerTap = line.postback(inG(C), pickA.data);
	await line.send([strangerTap]);
	const tapWindow = sleep(ctx.replyWindowMs + 1000);
	// ChatDO processes a chat's events serially by timestamp. A later pickup of A3
	// must get past C's tap before B can select, without waking another agent.
	const repeat = line.postback(inG(C), button(quoteAck, PICKUP_LABEL).data);
	repeat.timestamp = Math.max(repeat.timestamp, strangerTap.timestamp + 1);
	await line.send([repeat]);
	check(mentions(await replyTo(repeat, "the previous answer after C's tap"), "[A3]"), "C could not pick up A3 again");
	check(line.repliesTo(strangerTap).length === 0, "C tapped B's chooser and got a reply, want it ignored");
	check(agent.runs.length === runsBeforeChooser, "C's tap on B's chooser woke an agent");

	agent.script(a.routine, { delayMs: 5000, text: "[A4] 駅前の居酒屋を3件見つけました" });
	const choose = line.postback(inG(B), pickA.data);
	await line.send([choose]);
	const pending = await replyTo(choose, "the acknowledgement as soon as A's bot has the request");
	check(!mentions(pending, "[A4]"), "the answer came before the acknowledgement");
	check(mentions(pending, `AのGrok Bot${GROUP_ACK}`), `the acknowledgement does not name AのGrok Bot: ${JSON.stringify(pending.messages)}`);
	const pickup = button(pending, PICKUP_LABEL);
	// Pressed before the 5 s agent has answered: still thinking, with the button again.
	const early = line.postback(inG(B), pickup.data);
	await line.send([early]);
	const thinking = await replyTo(early, "still thinking on an early [結果を見る]");
	check(mentions(thinking, "まだ考えています。少ししてからもう一度押してください。"), `an early press got ${JSON.stringify(thinking.messages)}`);
	check(button(thinking, PICKUP_LABEL).data === pickup.data, "the still-thinking reply has no [結果を見る] for the same request");
	for (const userId of [A, B]) {
		const path = `/v2/bot/group/${G}/member/${userId}`;
		check(line.calls.some((call) => call.path === path), `no membership check ${path} before waking A's bot`);
	}

	// B asked, so the prompt tells A's bot the requester is not its owner. The request_id
	// belongs to A: B's own bearer cannot answer it, whatever B's agent is told to do.
	const chosen = agent.runsOf(a.routine)[3];
	check(chosen?.requestId, "no request_id for the request B chose A's bot for");
	check(chosen.prompt?.includes("この依頼の依頼者は持ち主ではありません。"), "B asked, so the prompt must say the requester is not the owner");
	check(ctx.agent.mcpUrl, "no MCP url for the fake agent");
	const stolen = await callTool(ctx.agent.mcpUrl, b.bearer, SEND_TOOL, { request_id: chosen.requestId, text: "[A5] 横取りします" });
	check(stolen.status === "rejected" && JSON.stringify(stolen.result).includes("not_owner"), `B's bearer answered A's request: ${JSON.stringify(stolen)}`);

	// Being turned away costs nothing: the scripted answer still goes through.
	const late = await waitFor(`A's bot to call ${SEND_TOOL}`, () => agent.runsOf(a.routine)[3]?.mcp, 15_000);
	check(late.status === "queued_for_pickup", `${SEND_TOOL} after the window returned ${JSON.stringify(late)}, want queued_for_pickup`);

	const press = line.postback(inG(C), pickup.data);
	await line.send([press]);
	const picked = await replyTo(press, "the answer after pressing [結果を見る]");
	check(mentions(picked, "[A4]"), `[結果を見る] got ${JSON.stringify(picked.messages)}, want the [A4] answer`);
	const again = line.postback(inG(A), pickup.data);
	await line.send([again]);
	check(mentions(await replyTo(again, "the answer shown again"), "[A4]"), "a second [結果を見る] press did not show the answer again");

	check(!line.replies.some((call) => mentions(call, "[A5]")), "the answer sent with another owner's bearer reached the group");

	// Timers can outlive the queue. Keep watching throughout A4 and allow only B's run.
	await tapWindow;
	check(line.repliesTo(strangerTap).length === 0, "C's tap on B's chooser got a late reply");
	check(agent.runs.length === runsBeforeChooser + 1, "an extra agent woke after C's tap on B's chooser");

	// Redelivery reuses the original event IDs, so there is no fresh reply to wait for.
	const replies = line.replies.length;
	const runs = agent.runs.length;
	await line.send([ask, press], { redelivery: true });
	await sleep(ctx.replyWindowMs + 1000);
	check(line.replies.length === replies, `redelivered events added ${line.replies.length - replies} reply call(s)`);
	check(agent.runs.length === runs, "a redelivered event woke an agent again");
}
