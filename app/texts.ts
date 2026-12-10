import type { Access, AgentKind, ConnectionFailure, FailReason } from "../src/domain/types.ts";

export const ACCESS_LEVELS: readonly Access[] = ["none", "read", "readwrite"];
export const ACCESS_LABEL: Record<Access, string> = { none: "なし", read: "見るだけ", readwrite: "見る・変える" };

// Every failure says what happened, then what to do about it.
const FAILURE: Record<FailReason, Record<AgentKind, string>> = {
	wake_rejected: {
		grok: "Grok Bot に依頼を届けられませんでした。POST 先の URL とキーをもう一度貼り付けて保存してください。",
		muse: "Muse に依頼のメールを送れませんでした。Muse のアドレスをもう一度確かめてください。",
	},
	agent_key_invalid: {
		grok: "キーが使えませんでした。Grok Bot でルーティンを開き、Webhook 欄のキーをコピーし直して保存してください。",
		muse: "Muse に依頼のメールを送れませんでした。Muse のアドレスをもう一度確かめてください。",
	},
	agent_paused: {
		grok: "ルーティンが止まっています。Grok Bot でルーティンを再開してから、もう一度テスト送信してください。",
		muse: "Muse に依頼のメールを送れませんでした。Muse のアドレスをもう一度確かめてください。",
	},
	agent_busy: {
		grok: "Grok Bot が混み合っています。少し待ってから、もう一度テスト送信してください。",
		muse: "メールの送信が混み合っています。少し待ってから、もう一度テスト送信してください。",
	},
	dispatch_exhausted: {
		grok: "Grok Bot につながりませんでした。少し待ってから、もう一度テスト送信してください。",
		muse: "Muse にメールを届けられませんでした。少し待ってから、もう一度テスト送信してください。",
	},
	no_answer: {
		grok: "回答が届きませんでした。Grok Bot で承認したか、コネクタを追加したかを確かめてください。承認は30分で期限が切れます。",
		muse: "回答が届きませんでした。Muse で送信元アドレスの認証とコネクタの追加が終わっているか、承認したかを確かめてください。",
	},
	owner_blocked: {
		grok: "公式アカウントをブロックしています。ブロックを解除してから、もう一度テスト送信してください。",
		muse: "公式アカウントをブロックしています。ブロックを解除してから、もう一度テスト送信してください。",
	},
	member_unknown: { grok: "テスト送信を取り消しました。もう一度テスト送信してください。", muse: "テスト送信を取り消しました。もう一度テスト送信してください。" },
	owner_left: { grok: "テスト送信を取り消しました。もう一度テスト送信してください。", muse: "テスト送信を取り消しました。もう一度テスト送信してください。" },
	owner_unlinked: { grok: "テスト送信を取り消しました。もう一度テスト送信してください。", muse: "テスト送信を取り消しました。もう一度テスト送信してください。" },
	requester_left: { grok: "テスト送信を取り消しました。もう一度テスト送信してください。", muse: "テスト送信を取り消しました。もう一度テスト送信してください。" },
	unsent: { grok: "テスト送信を取り消しました。もう一度テスト送信してください。", muse: "テスト送信を取り消しました。もう一度テスト送信してください。" },
};

export function failureText(reason: FailReason | undefined, agent: AgentKind): string {
	return reason ? FAILURE[reason][agent] : "テスト送信がうまくいきませんでした。もう一度テスト送信してください。";
}

export const APPROVAL_HINT: Record<AgentKind, string> = {
	grok: "Grok Bot を開いて、承認の画面で「Allow」を押してください。承認は30分で期限が切れます。",
	muse: "Muse を開いて、送信の承認を許可してください。",
};

export const TIMEOUT_HINT: Record<AgentKind, string> = {
	grok: "まだ承認していなければ、Grok Bot で「Allow」を押してください。押すと回答が届きます。",
	muse: "まだ承認していなければ、Muse で送信を許可してください。許可すると回答が届きます。",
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
