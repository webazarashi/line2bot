import type { ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";
import { type MeView, RELAY_CODE_TTL_MS, type RelayCodeView } from "../src/api/contract.ts";
import type { AgentKind } from "../src/domain/types.ts";
import { ApiFailure, api, errorText } from "./api.ts";
import { AgentSetup } from "./agent-setup.tsx";
import { AGENT_NAME, CONNECTOR_NAME, grokPrompt, type Handoff, maskKey, musePrompt, readGrokHandback, readMuseHandback } from "./handoff.ts";
import type { Nav } from "./onboarding.tsx";
import { Button, CopyField, ErrorText, Loading, Note, Page, useAction } from "./ui.tsx";

type ConnectProps = { nav: Nav; me: MeView; onMe: (me: MeView) => void };

/** Step 1. One call mints the key and the relay address, so one prompt covers everything. */
function PromptStep({ kind, me, onPrompt }: { kind: AgentKind; me: MeView; onPrompt: () => void }) {
	const [prompt, setPrompt] = useState<string | null>(null);
	const [token, setToken] = useState<string | null>(null);
	const make = useAction(async () => {
		const keys = await api.issueHandoffKeys({ kind });
		const handoff: Handoff = { mcpUrl: me.mcpUrl, token: keys.token, permissions: me.permissions, botName: me.botName, relayAddress: keys.relayAddress ?? me.relayAddress };
		setPrompt(kind === "muse" ? musePrompt(handoff) : grokPrompt(handoff));
		setToken(keys.token);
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
					{token && <CopyField label="API キー（キーの入力ページに入れる）" value={token} code secret />}
					<p class="help">
						{AGENT_NAME[kind]}がキーの入力ページを出したら、この API キーをコピーして入れてください。あなた専用のキーなので、ほかの人には見せないでください。
					</p>
					<Button kind="quiet" busy={make.busy} onClick={() => make.run()}>
						作り直す
					</Button>
					<p class="help">作り直すと、前のキーは使えなくなります。{AGENT_NAME[kind]}には新しいキーを入れ直してください。</p>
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

/** A step the owner may skip: the prompt already asked the agent to do it. Starts closed. */
function Optional(props: { title: string; children: ComponentChildren }) {
	return (
		<details class="optional">
			<summary>
				<h2>{props.title}</h2>
			</summary>
			<div class="stack">{props.children}</div>
		</details>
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
	const save = useAction(async () => {
		if (ready) onMe(await api.saveConnection({ kind: "grok", webhookUrl: ready.url, webhookKey: ready.key }));
	});
	return (
		<Page title="Grok Bot とつなぐ" icon="link" step={nav.step} steps={nav.steps}>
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
					<Optional title="許可の設定を確かめる（任意）">
						<p>プロンプトで Grok Bot にも頼んでいますが、できていないことがあります。次のとおりになっているか確かめてください。</p>
						<AgentSetup kind="grok" permissions={me.permissions} botName={me.botName} />
						<Note tone="warn" title="確認は30分で期限が切れます">
							許可していない操作の確認を出したまま30分たつと、その回答は LINE に届きません。確認が来たら早めに答えてください。
						</Note>
					</Optional>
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

/** Muse asks for this code while it adds the relay address as a sender it may use. It
 *  polls from the moment the page opens: the owner may have copied the prompt before
 *  reopening the mini app, and a code that already arrived must still show. */
function RelayCode({ waiting }: { waiting: boolean }) {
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
	if (!waiting) return null;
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
	const found = readMuseHandback(pasted);
	const saved = me.connected && me.agent === "muse";
	const save = useAction(async () => {
		if (found.museAddress) onMe(await api.saveConnection({ kind: "muse", museAddress: found.museAddress }));
	});
	return (
		<Page title="Muse とつなぐ" icon="link" step={nav.step} steps={nav.steps}>
			<p class="lead">プロンプトをコピーして Muse に渡し、返ってきた文章を貼り付けるだけです。</p>
			<ol class="steps">
				<li>
					<h2>プロンプトをコピーする</h2>
					<PromptStep kind="muse" me={me} onPrompt={() => setCopied(true)} />
				</li>
				<li>
					<h2>Muse に送る</h2>
					<p>Muse のチャットを開いて、コピーしたプロンプトをそのまま送ってください。Muse が設定を済ませて、返事をくれます。</p>
					<p>Muse が API キーの入力ページを出したら、①の「API キー」をコピーして入れてください。</p>
					<p>途中で Muse が6桁の認証コードを聞いてきます。届いたコードをここに出すので、Muse に伝えてください。</p>
					<RelayCode waiting={copied} />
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
						{saved && <p class="ok">{pasted.trim() === "" ? "保存済みです。つなぎ直すときだけ貼り付けてください。" : "保存しました。次の設定に進んでください。"}</p>}
						<ErrorText message={save.error} />
						<Button type="submit" kind="secondary" busy={save.busy} disabled={found.museAddress === null}>
							保存する
						</Button>
					</form>
				</li>
				<li>
					<Optional title="許可の設定を確かめる（任意）">
						<p>プロンプトで Muse にも頼んでいますが、できていないことがあります。次のとおりになっているか確かめてください。</p>
						<AgentSetup kind="muse" permissions={me.permissions} botName={me.botName} />
					</Optional>
				</li>
			</ol>
			<Footer nav={nav} ready={saved} hint={copied ? "Muse の返事を貼り付けて保存してください。" : "プロンプトを作ってコピーしてください。"} />
		</Page>
	);
}
