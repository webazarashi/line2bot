import { BOT_NAME_MAX, includesLine, parseBotName } from "../src/domain/ids.ts";
import type { AgentKind, ConnectionFailure, FailReason } from "../src/domain/types.ts";

/**
 * The line under the nickname field, or null. "LINE" is called out the moment it is typed;
 * the rest wait until the owner leaves the field or presses next, so a field that opens
 * empty does not open on an error.
 */
export function nicknameError(name: string, touched: boolean): string | null {
	if (parseBotName(name)) return null;
	if (includesLine(name)) return "「LINE」を含む名前は使えません。LINE が自社サービスと紛らわしい名前を禁じているためです。";
	if (!touched) return null;
	const length = [...name.trim()].length;
	if (length === 0) return "ニックネームを入力してください。";
	if (length > BOT_NAME_MAX) return `${BOT_NAME_MAX}文字以内にしてください（いま${length}文字）。`;
	return "使えない文字が含まれています。";
}

// Every failure says what happened, then what to do about it.
const FAILURE: Record<FailReason, Record<AgentKind, string>> = {
	wake_rejected: {
		muse: "Muse に依頼のメールを送れませんでした。Muse のアドレスをもう一度確かめてください。",
		grok: "Grok Bot に依頼を届けられませんでした。POST 先の URL とキーをもう一度貼り付けて保存してください。",
	},
	agent_key_invalid: {
		muse: "Muse に依頼のメールを送れませんでした。Muse のアドレスをもう一度確かめてください。",
		grok: "キーが使えませんでした。Grok Bot でルーティンを開き、Webhook 欄のキーをコピーし直して保存してください。",
	},
	agent_paused: {
		muse: "Muse に依頼のメールを送れませんでした。Muse のアドレスをもう一度確かめてください。",
		grok: "ルーティンが止まっています。Grok Bot でルーティンを再開してから、もう一度テスト送信してください。",
	},
	agent_busy: {
		muse: "メールの送信が混み合っています。少し待ってから、もう一度テスト送信してください。",
		grok: "Grok Bot が混み合っています。少し待ってから、もう一度テスト送信してください。",
	},
	dispatch_exhausted: {
		muse: "Muse にメールを届けられませんでした。少し待ってから、もう一度テスト送信してください。",
		grok: "Grok Bot につながりませんでした。少し待ってから、もう一度テスト送信してください。",
	},
	no_answer: {
		muse: "回答が届きませんでした。Muse で送信元アドレスの認証とコネクタの追加が終わっているか、確認のダイアログが出ていないかを確かめてください。",
		grok: "回答が届きませんでした。Grok Bot でコネクタを追加したか、確認のダイアログが出ていないかを確かめてください。確認は30分で期限が切れます。",
	},
	owner_blocked: {
		muse: "公式アカウントをブロックしています。ブロックを解除してから、もう一度テスト送信してください。",
		grok: "公式アカウントをブロックしています。ブロックを解除してから、もう一度テスト送信してください。",
	},
	member_unknown: { muse: "テスト送信を取り消しました。もう一度テスト送信してください。", grok: "テスト送信を取り消しました。もう一度テスト送信してください。" },
	owner_left: { muse: "テスト送信を取り消しました。もう一度テスト送信してください。", grok: "テスト送信を取り消しました。もう一度テスト送信してください。" },
	owner_unlinked: { muse: "テスト送信を取り消しました。もう一度テスト送信してください。", grok: "テスト送信を取り消しました。もう一度テスト送信してください。" },
	requester_left: { muse: "テスト送信を取り消しました。もう一度テスト送信してください。", grok: "テスト送信を取り消しました。もう一度テスト送信してください。" },
	unsent: { muse: "テスト送信を取り消しました。もう一度テスト送信してください。", grok: "テスト送信を取り消しました。もう一度テスト送信してください。" },
};

export function failureText(reason: FailReason | undefined, agent: AgentKind): string {
	return reason ? FAILURE[reason][agent] : "テスト送信がうまくいきませんでした。もう一度テスト送信してください。";
}

export const CONFIRM_HINT: Record<AgentKind, string> = {
	muse: "返信は確認なしで届きます。Muse が確認のダイアログを出したときだけ、許可してください。",
	grok: "返信は確認なしで届きます。Grok Bot が確認を求めたときだけ「Allow」を押してください。確認は30分で期限が切れます。",
};

export const TIMEOUT_HINT: Record<AgentKind, string> = {
	muse: "Muse が確認のダイアログを出していないか見てください。許可すると回答が届きます。",
	grok: "Grok Bot が確認を求めていないか見てください。「Allow」を押すと回答が届きます。",
};

export const WAKE_FAILURE: Record<ConnectionFailure, { title: string; fix: string }> = {
	agent_key_invalid: {
		title: "キーが使えませんでした",
		fix: "Grok Bot でルーティンを開き、Webhook 欄のキーをコピーし直して、「連携をやり直す」から保存してください。",
	},
	agent_paused: {
		title: "ルーティンが止まっています",
		fix: "Grok Bot でルーティンを開いて再開してください。次の依頼から届くようになります。",
	},
};
