import type { BotName, JobId } from "./ids.ts";
import { encodePostback } from "./postback.ts";
import type { AgentAnswer, FailReason } from "./types.ts";

/** Every bot speaks with the same avatar. Only the name tells the owners apart. */
export const BOT_ICON_PATH = "/icons/bot.png";

export type Sender = { name: string; iconUrl: string };
export type PostbackAction = { type: "postback"; label: string; data: string; displayText?: string };
export type FlexBubble = {
	type: "bubble";
	body: { type: "box"; layout: "vertical"; contents: { type: "text"; text: string; wrap: true }[] };
	footer?: {
		type: "box";
		layout: "vertical";
		spacing: "sm";
		contents: { type: "button"; style: "secondary"; height: "sm"; action: PostbackAction }[];
	};
};
export type LineMessage =
	| { type: "text"; text: string; quoteToken?: string; sender?: Sender }
	| { type: "flex"; altText: string; contents: FlexBubble; sender?: Sender };

export const REPLY_MESSAGES_MAX = 5;
const ALT_TEXT_MAX = 400;

export function botLabel(botName: BotName): string {
	return `${botName}さんのbot`;
}

function labelOf(botName: BotName | null): string {
	return botName ? botLabel(botName) : "bot";
}

export function senderOf(botName: BotName | null, baseUrl: string): Sender | undefined {
	return botName ? { name: botLabel(botName), iconUrl: `${baseUrl}${BOT_ICON_PATH}` } : undefined;
}

function bubble(text: string, actions: PostbackAction[], sender: Sender | undefined): LineMessage {
	const contents: FlexBubble = {
		type: "bubble",
		body: { type: "box", layout: "vertical", contents: [{ type: "text", text, wrap: true }] },
	};
	if (actions.length > 0) {
		contents.footer = {
			type: "box",
			layout: "vertical",
			spacing: "sm",
			contents: actions.map((action) => ({ type: "button", style: "secondary", height: "sm", action })),
		};
	}
	const altText = [...text].slice(0, ALT_TEXT_MAX).join("");
	return sender ? { type: "flex", altText, contents, sender } : { type: "flex", altText, contents };
}

function text(body: string, sender: Sender | undefined, quoteToken?: string): LineMessage {
	const message: LineMessage = { type: "text", text: body };
	if (quoteToken) message.quoteToken = quoteToken;
	if (sender) message.sender = sender;
	return message;
}

export function answerMessages(args: {
	job: JobId;
	answer: AgentAnswer;
	botName: BotName | null;
	baseUrl: string;
	quoteToken: string | null;
}): LineMessage[] {
	const sender = senderOf(args.botName, args.baseUrl);
	const messages = [text(args.answer.text, sender, args.quoteToken ?? undefined)];
	if (args.answer.buttons.length > 0) {
		const actions: PostbackAction[] = args.answer.buttons.map((b, idx) => ({
			type: "postback",
			label: b.label,
			data: encodePostback({ k: "btn", job: args.job, idx }),
			displayText: b.label,
		}));
		messages.push(bubble("ボタンで選べます", actions, sender));
	}
	return messages;
}

function pickupAction(job: JobId): PostbackAction {
	return { type: "postback", label: "結果を見る", data: encodePostback({ k: "pk", job }) };
}

export function pendingMessage(job: JobId, botName: BotName | null, baseUrl: string): LineMessage {
	return bubble(`${labelOf(botName)}が返信を準備しています。持ち主の承認を待っているかもしれません。`, [pickupAction(job)], senderOf(botName, baseUrl));
}

export function orphanMessage(job: JobId, botName: BotName | null, baseUrl: string): LineMessage {
	return bubble(`${labelOf(botName)}の回答が届いています`, [pickupAction(job)], senderOf(botName, baseUrl));
}

export type FailureContext = { baseUrl: string; appUrl: string; toOwner: boolean };

// Each one says what happened, then what to do. Only the owner can fix a setup problem,
// so only the owner gets sent to the mini app.
function unavailable(label: string, { appUrl, toOwner }: FailureContext): string {
	return toOwner ? `${label}は今は使えません。設定を確かめてください。\n${appUrl}` : `${label}は今は使えません。`;
}

const FAILURE_TEXT: Record<FailReason, (label: string, ctx: FailureContext) => string> = {
	wake_rejected: (l, ctx) => (ctx.toOwner ? `${l}に依頼を届けられませんでした。設定を確かめてください。\n${ctx.appUrl}` : `${l}に依頼を届けられませんでした。`),
	agent_key_invalid: unavailable,
	agent_paused: unavailable,
	agent_busy: () => "混み合っています。少し待ってから、もう一度呼んでください。",
	dispatch_exhausted: (l) => `${l}につながりませんでした。少し待ってから、もう一度呼んでください。`,
	member_unknown: () => "グループの参加者を確かめられなかったので、依頼を送れませんでした。少し待ってから、もう一度呼んでください。",
	no_answer: () => "承認されなかったので、返信できませんでした。もう一度呼んでください。",
	owner_left: (l) => `${l}の持ち主がこのグループにいないので、依頼を取り消しました。`,
	owner_unlinked: (l) => `${l}はこのグループでオフになっているので、依頼を取り消しました。`,
	requester_left: () => "依頼した人がこのグループにいないので、依頼を取り消しました。",
	owner_blocked: (l) => `${l}は止まっています。`,
	unsent: () => "依頼の発言が取り消されたので、依頼を取り消しました。",
};

export function failureMessage(reason: FailReason, botName: BotName | null, ctx: FailureContext): LineMessage {
	return text(FAILURE_TEXT[reason](labelOf(botName), ctx), senderOf(botName, ctx.baseUrl));
}

export function chooserMessage(job: JobId, candidates: BotName[]): LineMessage {
	const actions: PostbackAction[] = candidates.map((name, idx) => ({
		type: "postback",
		label: botLabel(name),
		data: encodePostback({ k: "sel", job, idx }),
	}));
	return bubble("誰のbotで答える？", actions, undefined);
}

export function guideMessage(where: "dm" | "group", appUrl: string): LineMessage {
	return where === "dm"
		? text(`あなたの AI（Grok Bot・Muse）とつなぐと、ここで話せます。次から設定してください。\n${appUrl}`, undefined)
		: text(`このグループには、まだ AI をつないだ人がいません。設定してから、もう一度呼んでください。\n${appUrl}`, undefined);
}

export function capNoticeMessage(): LineMessage {
	return text("このグループで bot を使えるのは12人までです。上限に達しているので、あなたの bot は登録できませんでした。", undefined);
}

export function firstUseNoticeMessage(): LineMessage {
	return text("bot を呼んだ発言は、その人がつないだ外部の AI（Grok Bot・Muse）に送られます。", undefined);
}

export function staleMessage(): LineMessage {
	return text("このボタンはもう使えません。期限が切れたか、すでに選ばれています。", undefined);
}

export function welcomeMessage(appUrl: string): LineMessage {
	return text(`友だち追加ありがとうございます。あなたの AI（Grok Bot・Muse）とつなぐと、ここで話せます。\n${appUrl}`, undefined);
}

export function joinMessages(): LineMessage[] {
	return [
		text("招待ありがとうございます。「@bot」と呼ぶと、AI をつないだ人の bot が答えます。", undefined),
		firstUseNoticeMessage(),
	];
}
