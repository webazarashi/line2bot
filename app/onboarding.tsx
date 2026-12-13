import { useState } from "preact/hooks";
import type { MeView } from "../src/api/contract.ts";
import { BOT_NAME_MAX, parseBotName } from "../src/domain/ids.ts";
import { botLabel } from "../src/domain/messages.ts";
import { ACTION_LABEL, ACTION_LEVELS, CALENDAR_LABEL, CALENDAR_LEVELS, type Permissions } from "../src/domain/permissions.ts";
import { AGENT_KINDS, type AgentKind } from "../src/domain/types.ts";
import { api } from "./api.ts";
import { AgentSetup } from "./agent-setup.tsx";
import { AGENT_NAME, CLEANUP_STEPS, SERVICE_NAME } from "./handoff.ts";
import { BotPreview, Button, ChooserPreview, ErrorText, Icon, type IconName, Note, Page, useAction } from "./ui.tsx";

export type Nav = { step?: number; steps?: number; nextLabel: string; onNext: () => void; onBack?: () => void };

type Fact = { icon: IconName; text: string };

/** What the owner should know before they start, shortest fact first. */
const FACTS: Fact[] = [
	{
		icon: "mention",
		text: "グループで読むのは bot 宛ての発言だけです。「@bot」と呼んだ発言、bot への引用返信、bot が出したボタンの操作だけを読みます。ほかの発言は読まず、保存もしません。1対1のトークでは、あなたが送った発言を AI に渡します。",
	},
	{ icon: "id", text: "AI に LINE のユーザー ID は渡しません。" },
	{ icon: "lock", text: "AI とのつなぎ先（キーなど）は暗号化して預かります。" },
	{
		icon: "clock",
		text: "やりとりの記録（トークの往復、受け取られなかった結果、グループとの紐付け）は24時間以内に自動で消えます。連携の設定は、あなたが解除するまで残ります。",
	},
	{ icon: "shieldCheck", text: "許可していない操作をしようとしたときは、あなたの確認が入ります。" },
	{ icon: "code", text: "ソースコードを公開しています。" },
];

export function Intro({ nav }: { nav: Nav }) {
	return (
		<Page title={`${SERVICE_NAME}をはじめる`}>
			<p class="lead">LINE で話しかけると、あなたの AI（Muse / Grok Bot）が代わりに答えます。グループでは「@bot」と呼んでください。</p>
			<ul class="facts">
				{FACTS.map((fact) => (
					<li key={fact.icon}>
						<span class="fact-mark">
							<Icon name={fact.icon} />
						</span>
						<span>{fact.text}</span>
					</li>
				))}
			</ul>
			<div class="actions">
				<Button onClick={nav.onNext}>はじめる</Button>
				<p class="help actions-hint">
					はじめると、
					<a href="/terms/" target="_blank" rel="noreferrer">
						利用規約
					</a>
					と
					<a href="/privacy/" target="_blank" rel="noreferrer">
						プライバシーポリシー
					</a>
					に同意したことになります。
				</p>
			</div>
		</Page>
	);
}

const AGENT_SUMMARY: Record<AgentKind, string> = {
	muse: "Muse を使っている人はこちら。依頼はメールで届きます。",
	grok: "Grok Bot を使っている人はこちら。依頼はすぐ届きます。",
};
const AGENT_LOGO: Record<AgentKind, string> = { muse: "/brand/muse.svg", grok: "/brand/grokbot.webp" };

export function AgentPick(props: { nav: Nav; agent: AgentKind; onPick: (agent: AgentKind) => void }) {
	return (
		<Page title="どちらの AI とつなぐ？" icon="sparkle" step={props.nav.step} steps={props.nav.steps}>
			<form
				onSubmit={(e) => {
					e.preventDefault();
					props.nav.onNext();
				}}
			>
				<fieldset class="choices choices-cards">
					<legend class="sr-only">つなぐ AI</legend>
					{AGENT_KINDS.map((kind) => (
						<label class="choice choice-card" key={kind}>
							<input type="radio" name="agent" value={kind} checked={props.agent === kind} onChange={() => props.onPick(kind)} />
							<span class="choice-body">
								<img class="choice-logo" src={AGENT_LOGO[kind]} alt="" width={48} height={48} />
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
	if (length === 0) return "ニックネームを入力してください。";
	if (length > BOT_NAME_MAX) return `${BOT_NAME_MAX}文字以内にしてください（いま${length}文字）。`;
	if (name.normalize("NFKC").toUpperCase().includes("LINE")) return "「LINE」を含む名前は使えません。";
	return "使えない文字が含まれています。";
}

/**
 * The nickname, and nowhere else to get lost. It opens with the LINE display name when
 * the owner has saved nothing yet; what reaches the server is only what they settled on.
 */
export function Profile(props: { nav: Nav; me: MeView; suggestion: string; onSaved: (me: MeView) => void }) {
	const [name, setName] = useState(props.me.botName ?? props.suggestion);
	const [touched, setTouched] = useState(false);
	const problem = nameProblem(name);
	const parsed = parseBotName(name);
	const label = parsed ? botLabel(parsed) : "○○さんのbot";
	const save = useAction(async () => {
		props.onSaved(await api.saveName({ botName: name.trim() }));
		props.nav.onNext();
	});
	return (
		<Page title="あなたのニックネームを入れてください" icon="person" step={props.nav.step} steps={props.nav.steps}>
			<form
				onSubmit={(e) => {
					e.preventDefault();
					setTouched(true);
					if (!problem) save.run();
				}}
			>
				<div class="field">
					<label for="bot-name">ニックネーム</label>
					<p class="help" id="bot-name-help">
						このニックネームは、あなたの bot の名前になります。14文字まで、「LINE」は入れられません。
					</p>
					<div class="input-row">
						<input
							id="bot-name"
							name="botName"
							value={name}
							autocomplete="off"
							enterkeyhint="done"
							aria-describedby="bot-name-help bot-name-error"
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
				<section class="card">
					<h2>LINE での見え方</h2>
					<p class="help">グループで「誰の bot で答える？」と聞くボタンに出ます。</p>
					<ChooserPreview label={label} />
					<p class="help">bot が答えるときの表示名になります。</p>
					<BotPreview label={label} text="金曜19時はどうですか？" />
				</section>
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

/** One row of the permission form. The level type travels with the row, so a row can
 *  only ever be set to a level that row offers. */
function Segment<T extends string>(props: { name: string; label: string; help: string; levels: readonly T[]; labels: Record<T, string>; value: T; onPick: (value: T) => void }) {
	return (
		<fieldset class="segment-row">
			<legend>
				{props.label}
				<span class="help-inline">{props.help}</span>
			</legend>
			<div class="segment">
				{props.levels.map((level) => (
					<label key={level}>
						<input type="radio" name={props.name} value={level} checked={props.value === level} onChange={() => props.onPick(level)} />
						<span>{props.labels[level]}</span>
					</label>
				))}
			</div>
		</fieldset>
	);
}

/**
 * What the AI may do. The dialog the owner gets for anything else comes from the agent's
 * own settings, so a change here is only finished once those are changed too: the setup
 * card below says so, and carries the new wording to paste.
 */
export function PermissionsPage(props: { nav: Nav; me: MeView; onSaved: (me: MeView) => void }) {
	const [permissions, setPermissions] = useState<Permissions>(props.me.permissions);
	const save = useAction(async () => {
		props.onSaved(await api.savePermissions({ permissions }));
		props.nav.onNext();
	});
	const changed = permissions.calendar !== props.me.permissions.calendar || permissions.actions !== props.me.permissions.actions;
	return (
		<Page title="AI に許すこと" icon="shield" step={props.nav.step} steps={props.nav.steps}>
			<p class="lead">AI が LINE の依頼に答えるときに、どこまでしてよいかを決めます。</p>
			<form
				onSubmit={(e) => {
					e.preventDefault();
					save.run();
				}}
			>
				<Segment
					name="calendar"
					label="カレンダー"
					help="予定を見る、入れる"
					levels={CALENDAR_LEVELS}
					labels={CALENDAR_LABEL}
					value={permissions.calendar}
					onPick={(calendar) => setPermissions({ ...permissions, calendar })}
				/>
				<Segment
					name="actions"
					label="そのほかの操作"
					help="メールの送信や予約など"
					levels={ACTION_LEVELS}
					labels={ACTION_LABEL}
					value={permissions.actions}
					onPick={(actions) => setPermissions({ ...permissions, actions })}
				/>
				<Note title="許可は「お願い」です">
					<p>
						選んだ許可は、AI への指示に含めて伝えます。ただし、頼み方によっては守られないことがあります。許可していない操作をしようとしたときは、Muse / Grok Bot
						の確認のダイアログが出るので、そこで止められます。
					</p>
					<p class="help">ダイアログが出るのは、このあとの連携の手順で Muse / Grok Bot 側の設定をしたときです。</p>
				</Note>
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
			{props.me.connected && props.me.agent && (
				<section class="card">
					<h2>{AGENT_NAME[props.me.agent]} 側の設定も変えてください</h2>
					<p>
						許可を変えたら、{AGENT_NAME[props.me.agent]}
						側の設定も同じにしないと、確認のダイアログが出ません。{changed ? "保存したあと、" : ""}次の内容にそろえてください。
					</p>
					<AgentSetup kind={props.me.agent} permissions={permissions} />
				</section>
			)}
		</Page>
	);
}

/**
 * Shown right after unlinking. This side is already clean; what is left is on the agent's
 * side, and only the owner can remove it. The way back starts at the agent picker, because
 * the saved agent is gone with the connection.
 */
export function Unlinked({ agent, onRestart }: { agent: AgentKind; onRestart: () => void }) {
	return (
		<Page title="連携を解除しました">
			<p class="lead">
				{AGENT_NAME[agent]} へのつなぎ先、返信に使っていたキー、グループとのつながりを消しました。ニックネームと、AI に許すことの設定は残っています。
			</p>
			<section class="card">
				<h2>{AGENT_NAME[agent]} 側で消してください</h2>
				<p class="help">{AGENT_NAME[agent]} 側に作ったものは、こちらからは消せません。次の2つを手で消してください。</p>
				<ul class="facts">
					{CLEANUP_STEPS[agent].map((step) => (
						<li key={step}>
							<span class="fact-mark">
								<Icon name="trash" />
							</span>
							<span>{step}</span>
						</li>
					))}
				</ul>
			</section>
			<div class="actions">
				<Button onClick={onRestart}>連携をはじめからやり直す</Button>
			</div>
		</Page>
	);
}
