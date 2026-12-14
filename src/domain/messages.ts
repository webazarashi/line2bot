import { cardSummary } from "./card.ts";
import {
	clipUnits,
	eventBubble,
	type FlexBubble,
	type FlexButton,
	fitsBubble,
	linkButtons,
	type PostbackAction,
	postbackButton,
	textBubble,
	textComponents,
	uriButton,
	withFooter,
} from "./flex.ts";
import type { JobId } from "./ids.ts";
import { isStructured, parseMarkdown, plainText } from "./markdown.ts";
import { encodePostback } from "./postback.ts";
import { AGENT_NAME, type AgentAnswer, type AgentKind, type FailReason, type Speaker } from "./types.ts";

/** line2bot's own avatar, for the mini app before an AI is chosen. LINE shows it for a reply with no speaker. */
export const BOT_ICON_PATH = "/icons/bot.png";
/**
 * Each AI speaks with its own icon in LINE's green (scripts/agent-icons.py), so the
 * avatar says which AI answered and the name says whose it is.
 */
export const AGENT_ICON_PATH: Record<AgentKind, string> = { muse: "/icons/bot-muse.png", grok: "/icons/bot-grok.png" };
/** LINE's limit for `sender.name`, and for a button's label. Counted in UTF-16 units. */
export const SENDER_NAME_MAX = 20;

export type Sender = { name: string; iconUrl: string };
/** The welcome card sent on follow. Only the parts of the Flex schema it uses. */
export type WelcomeBubble = {
	type: "bubble";
	size: "mega";
	hero: { type: "image"; url: string; size: "full"; aspectRatio: "2:1"; aspectMode: "cover"; backgroundColor: string };
	body: { type: "box"; layout: "vertical"; spacing: "md"; contents: WelcomePart[] };
	footer: { type: "box"; layout: "vertical"; spacing: "sm"; contents: WelcomeButton[] };
};
type WelcomeText = { type: "text"; text: string; wrap: true; size: "xl" | "sm"; weight?: "bold"; color?: string };
type WelcomeStep = {
	type: "box";
	layout: "horizontal";
	spacing: "md";
	contents: [
		{
			type: "box";
			layout: "vertical";
			width: "22px";
			height: "22px";
			cornerRadius: "11px";
			backgroundColor: string;
			justifyContent: "center";
			contents: [{ type: "text"; text: string; size: "xs"; weight: "bold"; color: "#FFFFFF"; align: "center" }];
		},
		{ type: "text"; text: string; size: "sm"; wrap: true; color: string; flex: 1; gravity: "center" },
	];
};
type WelcomePart = WelcomeText | { type: "separator"; margin: "md" } | { type: "box"; layout: "vertical"; spacing: "sm"; margin: "md"; contents: WelcomeStep[] };
type WelcomeButton = {
	type: "button";
	style: "primary" | "link";
	height: "sm";
	color?: string;
	action: { type: "uri"; label: string; uri: string };
};

export type LineMessage =
	| { type: "text"; text: string; quoteToken?: string; sender?: Sender }
	| { type: "flex"; altText: string; contents: FlexBubble | WelcomeBubble; sender?: Sender };

export const REPLY_MESSAGES_MAX = 5;
/** LINE's limit for the text a Flex message shows in notifications, the chat list and quotes. */
const ALT_TEXT_MAX = 1500;

/**
 * 「たくやのGrok Bot」. The AI's name is kept whole; a nickname saved under the old, longer
 * limit is cut short with「…」so the whole fits LINE's 20.
 */
export function speakerName({ botName, agent }: { botName: string; agent: AgentKind }): string {
	const suffix = `の${AGENT_NAME[agent]}`;
	return `${clipUnits(botName, SENDER_NAME_MAX - suffix.length)}${suffix}`;
}

function labelOf(speaker: Speaker | null): string {
	return speaker ? speakerName(speaker) : "bot";
}

export function senderOf(speaker: Speaker | null, baseUrl: string): Sender | undefined {
	return speaker ? { name: speakerName(speaker), iconUrl: `${baseUrl}${AGENT_ICON_PATH[speaker.agent]}` } : undefined;
}

function flex(contents: FlexBubble, altText: string, sender: Sender | undefined): LineMessage {
	const message: LineMessage = { type: "flex", altText: clipUnits(altText, ALT_TEXT_MAX), contents };
	if (sender) message.sender = sender;
	return message;
}

function plainBubble(text: string, buttons: FlexButton[]): FlexBubble {
	return withFooter({ type: "bubble", body: { type: "box", layout: "vertical", contents: [{ type: "text", text, wrap: true }] } }, buttons);
}

function bubble(text: string, actions: PostbackAction[], sender: Sender | undefined): LineMessage {
	return flex(plainBubble(text, actions.map(postbackButton)), text, sender);
}

function text(body: string, sender: Sender | undefined, quoteToken?: string): LineMessage {
	const message: LineMessage = { type: "text", text: body };
	if (quoteToken) message.quoteToken = quoteToken;
	if (sender) message.sender = sender;
	return message;
}

/**
 * One card when the answer is worth one, plain text otherwise, never more than two messages.
 * - An event card is always a card. The answer's text goes in under it when it fits; when it
 *   does not (too big, or a link that cannot be a button), it goes out as its own text.
 * - Text with headings or lists becomes a card when it fits, and stays text when it does not.
 * - Plain text loses its Markdown marks and keeps the quote of the request. LINE quotes only
 *   text, so a card goes out unquoted. Buttons ride in the card, or in a card after the text.
 */
export function answerMessages(args: {
	job: JobId;
	answer: AgentAnswer;
	speaker: Speaker | null;
	baseUrl: string;
	quoteToken: string | null;
	now: number;
}): LineMessage[] {
	const { answer, now } = args;
	const sender = senderOf(args.speaker, args.baseUrl);
	const doc = parseMarkdown(answer.text);
	const plain = text(plainText(doc) || answer.text, sender, args.quoteToken ?? undefined);
	const choices = answer.buttons.map((b, idx) =>
		postbackButton({ type: "postback", label: b.label, data: encodePostback({ k: "btn", job: args.job, idx }), displayText: b.label }),
	);
	const links = linkButtons(doc);
	if (answer.card) {
		const opener = answer.card.url ? [uriButton("カレンダーで開く", answer.card.url)] : [];
		const summary = cardSummary(answer.card, now);
		const whole = links && eventBubble(answer.card, now, textComponents(doc.blocks, "sm"), [...opener, ...links, ...choices]);
		if (whole && fitsBubble(whole)) return [flex(whole, summary, sender)];
		return [plain, flex(eventBubble(answer.card, now, [], [...opener, ...choices]), summary, sender)];
	}
	if (links && isStructured(doc)) {
		const whole = textBubble(doc.blocks, [...links, ...choices]);
		if (fitsBubble(whole)) return [flex(whole, plainText(doc), sender)];
	}
	return choices.length > 0 ? [plain, flex(plainBubble("ボタンで選べます", choices), "ボタンで選べます", sender)] : [plain];
}

function pickupAction(job: JobId): PostbackAction {
	return { type: "postback", label: "結果を見る", data: encodePostback({ k: "pk", job }) };
}

/**
 * How long to wait before pressing. A group hears this as soon as the AI has the request,
 * and an answer takes over a minute; a 1:1 chat hears it only after the reply window, most
 * of that minute already gone.
 */
const PRESS_AFTER: Record<"dm" | "group", string> = { group: "1分ほどしたら", dm: "少ししたら" };

export function pendingMessage(job: JobId, where: "dm" | "group", speaker: Speaker | null, baseUrl: string): LineMessage {
	return bubble(`${labelOf(speaker)}が考えています。${PRESS_AFTER[where]}［結果を見る］を押してください。`, [pickupAction(job)], senderOf(speaker, baseUrl));
}

export function stillPendingMessage(job: JobId, speaker: Speaker | null, baseUrl: string): LineMessage {
	return bubble("まだ考えています。少ししてからもう一度押してください。", [pickupAction(job)], senderOf(speaker, baseUrl));
}

export function orphanMessage(job: JobId, speaker: Speaker | null, baseUrl: string): LineMessage {
	return bubble(`${labelOf(speaker)}の回答が届いています`, [pickupAction(job)], senderOf(speaker, baseUrl));
}

export type FailureContext = { baseUrl: string; appUrl: string; toOwner: boolean };

/** The AI by its reply name, and the person who connected it. */
type Who = { label: string; owner: string };

// Each one says what happened, then what to do. Only the owner can fix a setup problem,
// so only the owner gets sent to the mini app.
function unavailable({ label }: Who, { appUrl, toOwner }: FailureContext): string {
	return toOwner ? `${label}は今は使えません。設定を確かめてください。\n${appUrl}` : `${label}は今は使えません。`;
}

const FAILURE_TEXT: Record<FailReason, (who: Who, ctx: FailureContext) => string> = {
	wake_rejected: ({ label }, ctx) => (ctx.toOwner ? `${label}に依頼を届けられませんでした。設定を確かめてください。\n${ctx.appUrl}` : `${label}に依頼を届けられませんでした。`),
	agent_key_invalid: unavailable,
	agent_paused: unavailable,
	agent_busy: () => "混み合っています。少し待ってから、もう一度呼んでください。",
	dispatch_exhausted: ({ label }) => `${label}につながりませんでした。少し待ってから、もう一度呼んでください。`,
	member_unknown: () => "グループの参加者を確かめられなかったので、依頼を送れませんでした。少し待ってから、もう一度呼んでください。",
	no_answer: () => "回答が間に合いませんでした。もう一度呼んでください。",
	owner_left: ({ owner }) => `${owner}がこのグループにいないので、依頼を取り消しました。`,
	owner_unlinked: ({ label }) => `${label}はこのグループでオフになっているので、依頼を取り消しました。`,
	requester_left: () => "依頼した人がこのグループにいないので、依頼を取り消しました。",
	owner_blocked: ({ label }) => `${label}は止まっています。`,
	unsent: () => "依頼の発言が取り消されたので、依頼を取り消しました。",
};

export function failureMessage(reason: FailReason, speaker: Speaker | null, ctx: FailureContext): LineMessage {
	const who = { label: labelOf(speaker), owner: speaker ? `${speaker.botName}さん` : "AI をつないだ人" };
	return text(FAILURE_TEXT[reason](who, ctx), senderOf(speaker, ctx.baseUrl));
}

export function chooserMessage(job: JobId, candidates: Speaker[]): LineMessage {
	const actions: PostbackAction[] = candidates.map((speaker, idx) => ({
		type: "postback",
		label: speakerName(speaker),
		data: encodePostback({ k: "sel", job, idx }),
	}));
	return bubble("誰の AI で答える？", actions, undefined);
}

export function guideMessage(where: "dm" | "group", appUrl: string): LineMessage {
	return where === "dm"
		? text(`あなたの AI（Muse・Grok Bot）とつなぐと、ここで話せます。次から設定してください。\n${appUrl}`, undefined)
		: text(`このグループには、まだ AI をつないだ人がいません。設定してから、もう一度呼んでください。\n${appUrl}`, undefined);
}

export function capNoticeMessage(): LineMessage {
	return text("このグループで bot を使えるのは12人までです。上限に達しているので、あなたの bot は登録できませんでした。", undefined);
}

export function firstUseNoticeMessage(): LineMessage {
	return text("bot を呼んだ発言は、その人がつないだ外部の AI（Muse・Grok Bot）に送られます。", undefined);
}

export function staleMessage(): LineMessage {
	return text("このボタンはもう使えません。期限が切れたか、すでに選ばれています。", undefined);
}

/** Deep enough to carry white text at 4.5:1; the LP's buttons use the same green. */
const WELCOME_GREEN = "#0B8540";
const WELCOME_SUB = "#5A5A5A";
const WELCOME_STEPS = ["ミニアプリで、あなたの AI とつなぐ", "このトークで話しかける", "グループに招待して「@bot」と呼ぶ"];

/** Sent on follow (and on unblocking, which LINE also reports as a follow). One card: the
 *  logo, what this is, the three steps, and the button that opens the mini app. */
export function welcomeMessage(appUrl: string, baseUrl: string): LineMessage {
	const contents: WelcomeBubble = {
		type: "bubble",
		size: "mega",
		hero: { type: "image", url: `${baseUrl}/brand/welcome.png`, size: "full", aspectRatio: "2:1", aspectMode: "cover", backgroundColor: "#0BC456" },
		body: {
			type: "box",
			layout: "vertical",
			spacing: "md",
			contents: [
				{ type: "text", text: "LINE Bot連携へようこそ", wrap: true, size: "xl", weight: "bold" },
				{ type: "text", text: "あなたの AI（Muse / Grok Bot）とつなぐと、このトークやグループで話せます。", wrap: true, size: "sm", color: WELCOME_SUB },
				{ type: "separator", margin: "md" },
				{
					type: "box",
					layout: "vertical",
					spacing: "sm",
					margin: "md",
					contents: WELCOME_STEPS.map((step, index) => ({
						type: "box",
						layout: "horizontal",
						spacing: "md",
						contents: [
							{
								type: "box",
								layout: "vertical",
								width: "22px",
								height: "22px",
								cornerRadius: "11px",
								backgroundColor: WELCOME_GREEN,
								justifyContent: "center",
								contents: [{ type: "text", text: String(index + 1), size: "xs", weight: "bold", color: "#FFFFFF", align: "center" }],
							},
							{ type: "text", text: step, size: "sm", wrap: true, color: "#111111", flex: 1, gravity: "center" },
						],
					})),
				},
			],
		},
		footer: {
			type: "box",
			layout: "vertical",
			spacing: "sm",
			contents: [
				{ type: "button", style: "primary", height: "sm", color: WELCOME_GREEN, action: { type: "uri", label: "ミニアプリで設定する", uri: appUrl } },
				{ type: "button", style: "link", height: "sm", color: WELCOME_GREEN, action: { type: "uri", label: "使い方を見る", uri: `${baseUrl}/#how` } },
			],
		},
	};
	return { type: "flex", altText: "LINE Bot連携へようこそ。ミニアプリで、あなたの AI（Muse / Grok Bot）とつなぐと、ここで話せます。", contents };
}

export function joinMessages(): LineMessage[] {
	return [
		text("招待ありがとうございます。「@bot」と呼ぶと、AI をつないだ人の bot が答えます。", undefined),
		firstUseNoticeMessage(),
	];
}
