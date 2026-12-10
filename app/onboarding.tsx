import { useState } from "preact/hooks";
import type { MeView } from "../src/api/contract.ts";
import { BOT_NAME_MAX, parseBotName } from "../src/domain/ids.ts";
import { botLabel } from "../src/domain/messages.ts";
import { AGENT_KINDS, type AgentKind, type Permissions } from "../src/domain/types.ts";
import { api } from "./api.ts";
import { AGENT_NAME, SERVICE_NAME } from "./handoff.ts";
import { ACCESS_LABEL, ACCESS_LEVELS } from "./texts.ts";
import { BotPreview, Button, ErrorText, Page, useAction } from "./ui.tsx";

export type Nav = { step?: number; steps?: number; nextLabel: string; onNext: () => void; onBack?: () => void };

export function Intro({ nav }: { nav: Nav }) {
	return (
		<Page title={`${SERVICE_NAME}をはじめる`} step={nav.step} steps={nav.steps}>
			<p class="lead">LINE で話しかけると、あなたの AI（Muse・Grok Bot）が代わりに答えます。グループでは「@bot」と呼んでください。</p>
			<section class="card">
				<h2>先に知っておくこと</h2>
				<ul class="facts">
					<li>ほかの人の依頼への返信は、あなたが承認してから送られます。確認する範囲は、このあと選べます。</li>
					<li>AI に渡すのは依頼の文章だけです。LINE のユーザー ID は渡しません。</li>
					<li>グループでは、bot を呼んだ発言と bot への返信だけを読みます。ほかの発言は読みません。</li>
					<li>AI とのつなぎ先は暗号化して預かります。</li>
					<li>グループとのつながりは、23時間やり取りがないと消えます。</li>
				</ul>
			</section>
			<div class="actions">
				<Button onClick={nav.onNext}>はじめる</Button>
			</div>
		</Page>
	);
}

const AGENT_SUMMARY: Record<AgentKind, string> = {
	muse: "Muse を使っている人はこちら。依頼はメールで届きます。",
	grok: "Grok Bot を使っている人はこちら。依頼はすぐ届きます。",
};

export function AgentPick(props: { nav: Nav; agent: AgentKind; onPick: (agent: AgentKind) => void }) {
	return (
		<Page title="どちらの AI とつなぐ？" step={props.nav.step} steps={props.nav.steps}>
			<form
				onSubmit={(e) => {
					e.preventDefault();
					props.nav.onNext();
				}}
			>
				<fieldset class="choices">
					<legend class="sr-only">つなぐ AI</legend>
					{AGENT_KINDS.map((kind) => (
						<label class="choice" key={kind}>
							<input type="radio" name="agent" value={kind} checked={props.agent === kind} onChange={() => props.onPick(kind)} />
							<span class="choice-body">
								<span class="choice-title">{AGENT_NAME[kind]}</span>
								<span class="choice-text">{AGENT_SUMMARY[kind]}</span>
							</span>
						</label>
					))}
				</fieldset>
				<div class="actions">
					{props.nav.onBack && (
						<Button kind="quiet" onClick={props.nav.onBack}>
							戻る
						</Button>
					)}
					<Button type="submit">次へ</Button>
				</div>
			</form>
		</Page>
	);
}

function nameProblem(name: string): string | null {
	if (parseBotName(name)) return null;
	const length = [...name.trim()].length;
	if (length === 0) return "名前を入力してください。";
	if (length > BOT_NAME_MAX) return `${BOT_NAME_MAX}文字以内にしてください（いま${length}文字）。`;
	if (name.normalize("NFKC").toUpperCase().includes("LINE")) return "「LINE」を含む名前は使えません。";
	return "使えない文字が含まれています。";
}

const PERMISSION_ROWS: { key: keyof Permissions; label: string; help: string }[] = [
	{ key: "calendar", label: "カレンダー", help: "予定を見る、入れる" },
	{ key: "actions", label: "そのほかの操作", help: "メールの送信や予約など" },
];

export function Profile(props: { nav: Nav; me: MeView; onSaved: (me: MeView) => void }) {
	const [name, setName] = useState(props.me.botName ?? "");
	const [permissions, setPermissions] = useState<Permissions>(props.me.permissions);
	const [touched, setTouched] = useState(false);
	const problem = nameProblem(name);
	const parsed = parseBotName(name);
	const save = useAction(async () => {
		props.onSaved(await api.saveSettings({ botName: name.trim(), permissions }));
		props.nav.onNext();
	});
	return (
		<Page title="あなたの名前" step={props.nav.step} steps={props.nav.steps}>
			<form
				onSubmit={(e) => {
					e.preventDefault();
					setTouched(true);
					if (!problem) save.run();
				}}
			>
				<BotPreview label={parsed ? botLabel(parsed) : "○○さんのbot"} text="金曜19時はどうですか？" />
				<div class="field">
					<label for="bot-name">あなたの名前</label>
					<p class="help" id="bot-name-help">
						あなたの bot が答えるとき「{parsed ?? "○○"}さんのbot」と表示されます。グループで「誰の bot で答える？」と聞くボタンにも出ます。LINE の表示名は使いません。
					</p>
					<div class="input-row">
						<input
							id="bot-name"
							name="botName"
							value={name}
							autocomplete="off"
							enterkeyhint="done"
							aria-describedby={`bot-name-help bot-name-error`}
							aria-invalid={touched && problem ? "true" : "false"}
							onInput={(e) => setName(e.currentTarget.value)}
							onBlur={() => setTouched(true)}
						/>
						<span class="counter" aria-hidden="true">
							{[...name.trim()].length}/{BOT_NAME_MAX}
						</span>
					</div>
					<p class="field-error" id="bot-name-error">
						{touched ? problem : null}
					</p>
				</div>
				<fieldset class="field">
					<legend>AI に許すこと</legend>
					<p class="help">依頼といっしょに AI へ伝えます。AI が必ず守るとは限りません。最後の歯止めは、返信前のあなたの承認です。</p>
					{PERMISSION_ROWS.map((row) => (
						<fieldset class="segment-row" key={row.key}>
							<legend>
								{row.label}
								<span class="help-inline">{row.help}</span>
							</legend>
							<div class="segment">
								{ACCESS_LEVELS.map((access) => (
									<label key={access}>
										<input
											type="radio"
											name={row.key}
											value={access}
											checked={permissions[row.key] === access}
											onChange={() => setPermissions({ ...permissions, [row.key]: access })}
										/>
										<span>{ACCESS_LABEL[access]}</span>
									</label>
								))}
							</div>
						</fieldset>
					))}
				</fieldset>
				<ErrorText message={save.error} />
				<div class="actions">
					{props.nav.onBack && (
						<Button kind="quiet" onClick={props.nav.onBack}>
							戻る
						</Button>
					)}
					<Button type="submit" busy={save.busy}>
						{props.nav.nextLabel}
					</Button>
				</div>
			</form>
		</Page>
	);
}
