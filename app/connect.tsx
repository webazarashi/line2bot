import { useEffect, useState } from "preact/hooks";
import { type MeView, RELAY_CODE_TTL_MS, type RelayCodeView } from "../src/api/contract.ts";
import type { AgentKind } from "../src/domain/types.ts";
import { ApiFailure, api, errorText } from "./api.ts";
import type { Audience } from "../src/domain/approval.ts";
import { heldForApproval } from "../src/domain/approval.ts";
import {
	AGENT_NAME,
	APPROVAL_CHOICE,
	CONNECTOR_NAME,
	grokAskFirstRule,
	grokPrompt,
	type Handoff,
	maskKey,
	MUSE_PERMISSION_CHECK,
	musePrompt,
	readGrokHandback,
	readMuseHandback,
} from "./handoff.ts";
import type { Nav } from "./onboarding.tsx";
import { Button, CopyField, ErrorText, Loading, Note, Page, useAction } from "./ui.tsx";

type ConnectProps = { nav: Nav; me: MeView; onMe: (me: MeView) => void };

const AUDIENCE_LABEL: Record<Audience, string> = { owner: "あなた自身の依頼", other: "ほかの人の依頼" };

/** Step 4's heading and lead follow the choice made on the approval screen. */
function ApprovalHeading({ approval }: { approval: MeView["approval"] }) {
	return <h2>{approval === "never" ? "確認なしで返信する設定です" : approval === "always" ? "返信の前に毎回あなたに確認する" : "ほかの人の依頼だけ、返信の前に確認する"}</h2>;
}

/** Step 1. One call mints the key and the relay address, so one prompt covers everything. */
function PromptStep({ kind, me, onPrompt }: { kind: AgentKind; me: MeView; onPrompt: () => void }) {
	const [prompt, setPrompt] = useState<string | null>(null);
	const make = useAction(async () => {
		const keys = await api.issueHandoffKeys({ kind });
		const handoff: Handoff = { mcpUrl: me.mcpUrl, token: keys.token, approval: me.approval, relayAddress: keys.relayAddress ?? me.relayAddress };
		setPrompt(kind === "muse" ? musePrompt(handoff) : grokPrompt(handoff));
		onPrompt();
	});
	return (
		<div class="stack">
			{prompt === null ? (
				<>
					<p>{AGENT_NAME[kind]}に渡す文章を作ります。あなた専用のキーが入るので、ほかの人には見せないでください。</p>
					<Button busy={make.busy} onClick={() => make.run()}>
						プロンプトを作る
					</Button>
				</>
			) : (
				<>
					<CopyField label={`${AGENT_NAME[kind]}に渡すプロンプト`} value={prompt} prose secret />
					<Button kind="quiet" busy={make.busy} onClick={() => make.run()}>
						プロンプトを作り直す
					</Button>
					<p class="help">作り直すと、前のプロンプトに入っていたキーは使えなくなります。新しいプロンプトを渡し直してください。</p>
				</>
			)}
			<ErrorText message={make.error} />
		</div>
	);
}

/** What the paste field found, shown back to the owner before anything is saved. */
function Found({ label, value, masked }: { label: string; value: string | null; masked?: boolean }) {
	return (
		<p class={value ? "ok" : "help"}>
			{label}: {value ? (masked ? maskKey(value) : value) : "見つかりませんでした"}
		</p>
	);
}

function PasteField({ label, hint, value, onInput }: { label: string; hint: string; value: string; onInput: (text: string) => void }) {
	return (
		<div class="field">
			<label for="handback">{label}</label>
			<p class="help" id="handback-help">
				{hint}
			</p>
			<textarea id="handback" name="handback" rows={4} value={value} aria-describedby="handback-help" onInput={(e) => onInput(e.currentTarget.value)} />
		</div>
	);
}

function Footer(props: { nav: Nav; ready: boolean; hint: string }) {
	return (
		<div class="actions">
			{props.nav.onBack && (
				<Button kind="quiet" onClick={props.nav.onBack}>
					戻る
				</Button>
			)}
			<Button disabled={!props.ready} onClick={props.nav.onNext}>
				{props.nav.nextLabel}
			</Button>
			{!props.ready && <p class="help actions-hint">{props.hint}</p>}
		</div>
	);
}

export function GrokConnect({ nav, me, onMe }: ConnectProps) {
	const [copied, setCopied] = useState(false);
	const [pasted, setPasted] = useState("");
	const found = readGrokHandback(pasted);
	const ready = found.url !== null && found.key !== null ? { url: found.url, key: found.key } : null;
	const saved = me.connected && me.agent === "grok";
	const held = heldForApproval(me.approval);
	const save = useAction(async () => {
		if (ready) onMe(await api.saveConnection({ kind: "grok", webhookUrl: ready.url, webhookKey: ready.key }));
	});
	return (
		<Page title="Grok Bot とつなぐ" step={nav.step} steps={nav.steps}>
			<p class="lead">プロンプトをコピーして Grok Bot に渡し、返ってきた文章を貼り付けるだけです。</p>
			<ol class="steps">
				<li>
					<h2>プロンプトをコピーする</h2>
					<PromptStep kind="grok" me={me} onPrompt={() => setCopied(true)} />
				</li>
				<li>
					<h2>Grok Bot に送る</h2>
					<p>Grok Bot のチャットを開いて、コピーしたプロンプトをそのまま送ってください。Grok Bot が設定を済ませて、返事をくれます。</p>
				</li>
				<li>
					<h2>返事を貼り付ける</h2>
					<form
						class="stack"
						onSubmit={(e) => {
							e.preventDefault();
							save.run();
						}}
					>
						<PasteField
							label="Grok Bot の返事"
							hint="返事をまるごと貼り付けてください。必要な2つだけを取り出します。Grok Bot が返してくれなかったときは、ルーティンの Webhook 欄から POST 先の URL とキーをコピーして貼り付けてください。"
							value={pasted}
							onInput={setPasted}
						/>
						{pasted.trim() !== "" && (
							<div aria-live="polite">
								<Found label="POST 先の URL" value={found.url} />
								<Found label="キー" value={found.key} masked />
							</div>
						)}
						{saved && <p class="ok">{pasted.trim() === "" ? "保存済みです。つなぎ直すときだけ貼り付けてください。" : "保存しました。次の設定に進んでください。"}</p>}
						<ErrorText message={save.error} />
						<Button type="submit" kind="secondary" busy={save.busy} disabled={ready === null}>
							保存する
						</Button>
					</form>
				</li>
				<li>
					<ApprovalHeading approval={me.approval} />
					<p>{APPROVAL_CHOICE[me.approval].detail}</p>
					{held.length === 0 ? (
						<Note tone="warn" title="Grok Bot には確認のルールを入れません">
							Auto-review の Custom rules に {CONNECTOR_NAME} の送信ツールのルールが残っていたら、消してください。確認を入れ直すときは、ホームの「返信する前の確認」で選び直してください。
						</Note>
					) : (
						<>
							<p>
								Grok Bot で Settings → General → Bot → Auto-review → Custom rules を開いて、ルールを{held.length}つ足します。1つのルールに1つの操作を書きます。
							</p>
							<ol class="plain-steps">
								{held.map((audience) => (
									<li key={audience}>
										「When Grok Bot wants to」に次の文を貼り、「It should」で「Ask first」を選びます。
										<CopyField label={`貼り付ける文（${AUDIENCE_LABEL[audience]}）`} value={grokAskFirstRule(audience)} prose />
									</li>
								))}
							</ol>
							<Note tone="warn" title="承認は30分で期限が切れます">
								期限が切れると、その回答は LINE に届きません。依頼が来たら早めに承認してください。
							</Note>
						</>
					)}
				</li>
			</ol>
			<Footer nav={nav} ready={saved} hint={copied ? "Grok Bot の返事を貼り付けて保存してください。" : "プロンプトを作ってコピーしてください。"} />
		</Page>
	);
}

function formatTime(ms: number): string {
	return new Date(ms).toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" });
}

const INBOX_POLL_MS = 5000;

/** Muse asks for this code while it adds the relay address as a sender it may use. */
function RelayCode() {
	const [found, setFound] = useState<RelayCodeView | null>(null);
	const [error, setError] = useState<string | null>(null);
	useEffect(() => {
		let alive = true;
		async function check() {
			try {
				const latest = await api.relayCode();
				if (alive) {
					setFound(latest);
					setError(null);
				}
			} catch (e) {
				if (!alive) return;
				if (e instanceof ApiFailure && e.status === 404) setFound(null);
				else setError(errorText(e));
			}
		}
		check();
		const timer = setInterval(check, INBOX_POLL_MS);
		return () => {
			alive = false;
			clearInterval(timer);
		};
	}, []);
	const receivedAt = found?.receivedAt;
	useEffect(() => {
		if (receivedAt === undefined) return;
		const timer = setTimeout(() => setFound(null), receivedAt + RELAY_CODE_TTL_MS - Date.now());
		return () => clearTimeout(timer);
	}, [receivedAt]);
	if (found) {
		return (
			<div class="stack" aria-live="polite">
				<CopyField label={`認証コード（${formatTime(found.receivedAt)} に届きました）`} value={found.code} code />
				<p class="help">このコードを Muse に伝えてください。15分で使えなくなります。</p>
			</div>
		);
	}
	return (
		<div aria-live="polite">
			<Loading label="Muse からの認証コードを待っています" />
			<ErrorText message={error} />
		</div>
	);
}

export function MuseConnect({ nav, me, onMe }: ConnectProps) {
	const [copied, setCopied] = useState(false);
	const [pasted, setPasted] = useState("");
	const [wake, setWake] = useState<"mail" | "poll">("mail");
	const found = readMuseHandback(pasted);
	const saved = me.connected && me.agent === "muse";
	const save = useAction(async () => {
		if (found.museAddress) onMe(await api.saveConnection({ kind: "muse", museAddress: found.museAddress, wake }));
	});
	return (
		<Page title="Muse とつなぐ" step={nav.step} steps={nav.steps}>
			<p class="lead">プロンプトをコピーして Muse に渡し、返ってきた文章を貼り付けるだけです。</p>
			<ol class="steps">
				<li>
					<h2>プロンプトをコピーする</h2>
					<PromptStep kind="muse" me={me} onPrompt={() => setCopied(true)} />
				</li>
				<li>
					<h2>Muse に送る</h2>
					<p>Muse のチャットを開いて、コピーしたプロンプトをそのまま送ってください。Muse が設定を済ませて、返事をくれます。</p>
					{copied && (
						<>
							<p>途中で Muse が6桁の認証コードを聞いてきます。届いたコードをここに出すので、Muse に伝えてください。</p>
							<RelayCode />
						</>
					)}
				</li>
				<li>
					<h2>返事を貼り付ける</h2>
					<form
						class="stack"
						onSubmit={(e) => {
							e.preventDefault();
							save.run();
						}}
					>
						<PasteField
							label="Muse の返事"
							hint="返事をまるごと貼り付けてください。Muse のアドレスだけを取り出します。Muse が返してくれなかったときは、@muse.ai のアドレスを貼り付けてください。"
							value={pasted}
							onInput={setPasted}
						/>
						{pasted.trim() !== "" && (
							<div aria-live="polite">
								<Found label="Muse のアドレス" value={found.museAddress} />
							</div>
						)}
						<fieldset class="field">
							<legend>依頼の届け方</legend>
							<label class="radio-line">
								<input type="radio" name="wake" value="mail" checked={wake === "mail"} onChange={() => setWake("mail")} />
								<span>メールで届ける（おすすめ。すぐ届きます）</span>
							</label>
							<label class="radio-line">
								<input type="radio" name="wake" value="poll" checked={wake === "poll"} onChange={() => setWake("poll")} />
								<span>Muse に取りに来てもらう（数分遅れます。メールが使えないときだけ）</span>
							</label>
						</fieldset>
						{wake === "poll" && <p class="help">あわせて、定期タスクで list_pending_requests を呼んで依頼に答えるよう Muse に頼んでください。</p>}
						{saved && <p class="ok">{pasted.trim() === "" ? "保存済みです。つなぎ直すときだけ貼り付けてください。" : "保存しました。次の設定に進んでください。"}</p>}
						<ErrorText message={save.error} />
						<Button type="submit" kind="secondary" busy={save.busy} disabled={found.museAddress === null}>
							保存する
						</Button>
					</form>
				</li>
				<li>
					<ApprovalHeading approval={me.approval} />
					<p>{APPROVAL_CHOICE[me.approval].detail}</p>
					<p>
						プロンプトで Muse にも頼んでいますが、できていないことがあります。Muse で 設定 → コネクタ → {CONNECTOR_NAME} を開いて、{MUSE_PERMISSION_CHECK[me.approval]}
					</p>
					{me.approval === "others" && (
						<Note title="ツールごとに選べないときは">
							書き込みをすべて「Ask」にすると、あなた自身の依頼でも確認が届きます。「毎回確認する」と同じ動きです。それが嫌なら、ホームの「返信する前の確認」で選び直してください。
						</Note>
					)}
				</li>
			</ol>
			<Footer nav={nav} ready={saved} hint={copied ? "Muse の返事を貼り付けて保存してください。" : "プロンプトを作ってコピーしてください。"} />
		</Page>
	);
}
