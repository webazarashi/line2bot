import { useEffect, useRef, useState } from "preact/hooks";
import type { MeView } from "../src/api/contract.ts";
import { BOT_NAME_MAX, parseBotName } from "../src/domain/ids.ts";
import { speakerName } from "../src/domain/messages.ts";
import {
	type Access,
	ACCESS_LABEL,
	ACCESS_LEVELS,
	ACCESS_MEANING,
	ACTION_LEVELS,
	CALENDAR_LEVELS,
	type Category,
	CATEGORY_HELP,
	CATEGORY_LABEL,
	OTHERS_TITLE,
	type Permissions,
} from "../src/domain/permissions.ts";
import { AGENT_KINDS, AGENT_NAME, type AgentKind } from "../src/domain/types.ts";
import { api } from "./api.ts";
import { ACCOUNT_NAME, CLEANUP_STEPS, SERVICE_NAME } from "./handoff.ts";
import { PermIcon } from "./perm-icon.tsx";
import { nicknameError } from "./texts.ts";
import { BotPreview, Button, ChooserPreview, ErrorText, Icon, type IconName, Note, Page, useAction } from "./ui.tsx";

export type Nav = { step?: number; steps?: number; nextLabel: string; onNext: () => void; onBack?: () => void };

type DocKey = "terms" | "privacy";
type Doc = { key: DocKey; title: string; path: string };

/** The two documents the owner agrees to, in the order the checkboxes read them. */
const DOCS: readonly Doc[] = [
	{ key: "terms", title: "利用規約", path: "/terms/" },
	{ key: "privacy", title: "プライバシーポリシー", path: "/privacy/" },
];

/** Agreeing is only offered once the document has been read to its end, so `read` gates `agreed`. */
type Consent = Record<DocKey, { read: boolean; agreed: boolean }>;
const UNREAD: Consent = { terms: { read: false, agreed: false }, privacy: { read: false, agreed: false } };

/** How near the bottom counts as the end: the page's last margin and rounding, not a paragraph. */
const END_SLACK_PX = 24;

/**
 * The document itself, inside the mini app. It is served from this same origin and nothing
 * sends a frame-blocking header, so the iframe reads it directly and the owner never leaves
 * LINE to agree to something.
 *
 * There is no close at the top. The one way out is the button pinned to the bottom, and it
 * stays disabled until the page has been scrolled to its end, which is also what marks the
 * document read. Escape is held back until then for the same reason; if the browser closes
 * the dialog anyway, the document simply stays unread.
 */
function DocReader(props: { doc: Doc | null; read: boolean; onEnd: (key: DocKey) => void; onClose: () => void }) {
	const { doc, read, onEnd, onClose } = props;
	const dialog = useRef<HTMLDialogElement>(null);
	const detach = useRef<(() => void) | null>(null);
	useEffect(() => {
		const el = dialog.current;
		if (!el) return;
		if (doc && !el.open) el.showModal();
		if (!doc && el.open) el.close();
		return () => {
			detach.current?.();
			detach.current = null;
		};
	}, [doc]);

	const watch = (frame: HTMLIFrameElement, current: Doc) => {
		detach.current?.();
		const win = frame.contentWindow;
		const page = frame.contentDocument;
		if (!win || !page) return;
		// The close stays disabled until the end, so the frame must never wander off to another
		// page: the owner could not get back. Should it happen anyway, bring the document back.
		if (win.location.pathname !== current.path) {
			frame.src = current.path;
			return;
		}
		// Links that leave the document (the site's header and footer) open outside the dialog;
		// the table of contents still jumps within it.
		for (const link of page.querySelectorAll<HTMLAnchorElement>("a[href]")) {
			if (link.pathname !== current.path || link.origin !== win.location.origin) {
				link.target = "_blank";
				link.rel = "noopener";
			}
		}
		const key = current.key;
		const check = () => {
			if (win.scrollY + win.innerHeight >= page.documentElement.scrollHeight - END_SLACK_PX) onEnd(key);
		};
		win.addEventListener("scroll", check, { passive: true });
		win.addEventListener("resize", check);
		// The page grows once its font arrives, so a short first measure is not the end.
		void page.fonts.ready.then(check);
		check();
		detach.current = () => {
			win.removeEventListener("scroll", check);
			win.removeEventListener("resize", check);
		};
	};

	return (
		<dialog
			ref={dialog}
			class="reader"
			aria-labelledby="reader-title"
			onClose={onClose}
			onCancel={(e) => {
				if (!read) e.preventDefault();
			}}
		>
			<div class="reader-head">
				<h2 id="reader-title">{doc?.title ?? ""}</h2>
			</div>
			{doc && <iframe key={doc.key} class="reader-frame" src={doc.path} title={doc.title} onLoad={(e) => watch(e.currentTarget, doc)} />}
			<div class="reader-foot">
				<Button onClick={onClose} disabled={!read}>
					{read ? "閉じる" : "最後まで読むと閉じられます"}
				</Button>
			</div>
		</dialog>
	);
}

export function Intro({ nav }: { nav: Nav }) {
	const [consent, setConsent] = useState<Consent>(UNREAD);
	const [reading, setReading] = useState<Doc | null>(null);
	const ready = DOCS.every((doc) => consent[doc.key].agreed);
	const mark = (key: DocKey, next: Partial<Consent[DocKey]>) => setConsent((now) => ({ ...now, [key]: { ...now[key], ...next } }));
	return (
		<Page title={`${SERVICE_NAME}をはじめる`}>
			<p class="lead">LINE で話しかけると、あなたの AI（Muse / Grok Bot）が代わりに答えます。グループでは「@bot」と呼んでください。</p>
			<p>はじめる前に、2つの文書を最後まで読んで、それぞれに同意してください。</p>
			<ul class="consents">
				{DOCS.map((doc) => {
					const state = consent[doc.key];
					return (
						<li key={doc.key} class={`consent${state.read ? "" : " consent-locked"}`}>
							<label class="consent-check" for={`consent-${doc.key}`}>
								<input
									id={`consent-${doc.key}`}
									type="checkbox"
									name={doc.key}
									checked={state.agreed}
									disabled={!state.read}
									aria-describedby={`consent-${doc.key}-hint`}
									onChange={(e) => mark(doc.key, { agreed: e.currentTarget.checked })}
								/>
								<span>{doc.title}に同意します</span>
							</label>
							<Button
								kind="secondary"
								onClick={() => setReading(doc)}
							>
								読む
							</Button>
							<p class="help consent-hint" id={`consent-${doc.key}-hint`}>
								{state.read ? "読みました。同意できるならチェックしてください。" : "先に「読む」で開き、最後まで読んでください。読み終えるまでチェックできません。"}
							</p>
						</li>
					);
				})}
			</ul>
			<div class="actions">
				<Button onClick={nav.onNext} disabled={!ready}>
					はじめる
				</Button>
				{!ready && <p class="help actions-hint">2つとも同意すると、はじめられます。</p>}
			</div>
			<DocReader
					doc={reading}
					read={reading ? consent[reading.key].read : false}
					onEnd={(key) => {
						if (!consent[key].read) mark(key, { read: true });
					}}
					onClose={() => setReading(null)}
				/>
		</Page>
	);
}

const AGENT_SUMMARY: Record<AgentKind, string> = {
	muse: "Muse を使っている人はこちら。返事まで1〜2分かかります。",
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

/**
 * The nickname, and nowhere else to get lost. It opens with the LINE display name when
 * the owner has saved nothing yet; what reaches the server is only what they settled on.
 *
 * Its first job is what the AI calls the owner. LINE's own use of it is narrow and worth
 * being exact about: `sender.name` substitutes the name on the message bubble only, and
 * LINE appends `from '<official account>'` to it. The talk list, the friend list and the
 * top of the talk room keep the official account's own name.
 * https://developers.line.biz/ja/docs/messaging-api/icon-nickname-switch/
 */
export function Profile(props: { nav: Nav; me: MeView; suggestion: string; onSaved: (me: MeView) => void }) {
	const [name, setName] = useState(props.me.botName ?? props.suggestion);
	const [touched, setTouched] = useState(false);
	const error = nicknameError(name, touched);
	const parsed = parseBotName(name);
	// The first run asks for the nickname before the AI, so it shows the name with either.
	const agents = props.me.agent ? [props.me.agent] : AGENT_KINDS;
	const shown = agents.map((agent) => ({ agent, label: parsed ? speakerName({ botName: parsed, agent }) : `○○の${AGENT_NAME[agent]}` }));
	const save = useAction(async () => {
		props.onSaved(await api.saveName({ botName: name.trim() }));
		props.nav.onNext();
	});
	return (
		<Page title="エージェントからなんと呼ばれたいですか？" icon="person" step={props.nav.step} steps={props.nav.steps}>
			<p class="lead">あなたの表示名を教えてください。AI はこの名前であなたを呼びます。</p>
			<form
				onSubmit={(e) => {
					e.preventDefault();
					setTouched(true);
					if (parsed) save.run();
				}}
			>
				<div class="field">
					<label for="bot-name">ニックネーム</label>
					<div class="input-row">
						<input
							id="bot-name"
							name="botName"
							value={name}
							maxLength={BOT_NAME_MAX}
							autocomplete="off"
							enterkeyhint="done"
							aria-describedby="bot-name-error"
							aria-invalid={error ? "true" : "false"}
							onInput={(e) => setName(e.currentTarget.value)}
							onBlur={() => setTouched(true)}
						/>
						<span class="counter" aria-hidden="true">
							{[...name.trim()].length}/{BOT_NAME_MAX}
						</span>
					</div>
					<p class="field-error" id="bot-name-error" aria-live="polite">
						{error}
					</p>
				</div>
				<section class="card">
					<h2>LINE での見え方</h2>
					<p>
						公式アカウントの名前（{ACCOUNT_NAME}）は全員共通で、変わりません。あなたの AI が返事をするときだけ、吹き出しの上に
						{shown.length === 1 ? `「${shown[0]?.label}」と出ます。` : "ニックネームと AI の名前が出ます。AI の名前とアイコンは、このあとつなぐ AI のものになります。"}
					</p>
					{shown.map(({ agent, label }) => (
						<BotPreview key={agent} label={label} agent={agent} from={ACCOUNT_NAME} text="金曜19時はどうですか？" />
					))}
					<p class="help">グループで連携している人が2人以上いるときは、誰の AI で答えるかを選ぶボタンにも出ます。</p>
					<ChooserPreview label={shown[0]?.label ?? ""} />
				</section>
				<ErrorText message={save.error} />
				<div class="actions">
					{props.nav.onBack && (
						<Button kind="quiet" onClick={props.nav.onBack}>
							戻る
						</Button>
					)}
					<Button type="submit" busy={save.busy} disabled={error !== null}>
						{props.nav.nextLabel}
					</Button>
				</div>
			</form>
		</Page>
	);
}

/**
 * One row of the permission form. Every row draws all three levels, so the rows read as one
 * scale. The levels a row may actually take travel with it as `levels`, so `find` hands back
 * the row's own type and a row can only ever be set to a level it offers; the rest are drawn
 * locked.
 */
function Segment<T extends Access>(props: { name: string; category: Category; icon: IconName; levels: readonly T[]; value: T; onPick: (value: T) => void }) {
	return (
		<fieldset class="segment-row">
			<legend>
				<span class="segment-mark">
					<Icon name={props.icon} />
				</span>
				{CATEGORY_LABEL[props.category]}
				<span class="help-inline">{CATEGORY_HELP[props.category]}</span>
			</legend>
			<div class="segment">
				{ACCESS_LEVELS.map((level) => {
					const pick = props.levels.find((offered) => offered === level);
					return (
						<label key={level}>
							<input
								type="radio"
								name={props.name}
								value={level}
								checked={props.value === level}
								disabled={pick === undefined}
								onChange={() => pick !== undefined && props.onPick(pick)}
							/>
							<span>
								<PermIcon level={level} />
								{ACCESS_LABEL[level]}
							</span>
						</label>
					);
				})}
			</div>
		</fieldset>
	);
}

/**
 * What the AI may do **for other people**. The owner's own requests are never limited, so
 * this screen only ever narrows a request that came from someone else in a group. The
 * choice travels with each request (src/domain/prompt.ts), so saving here is the whole
 * change: the agent's own settings stay as they were set up.
 */
export function PermissionsPage(props: { nav: Nav; me: MeView; onSaved: (me: MeView) => void }) {
	const [permissions, setPermissions] = useState<Permissions>(props.me.permissions);
	const save = useAction(async () => {
		props.onSaved(await api.savePermissions({ permissions }));
		props.nav.onNext();
	});
	const owner = props.me.botName ? `${props.me.botName}さん` : "あなた";
	return (
		<Page title={OTHERS_TITLE} icon="shield" step={props.nav.step} steps={props.nav.steps}>
			<p class="lead">あなた自身の依頼は、確認なしで何でもできます。ここでは、グループのほかの人が「@bot」で頼んだときに、どこまでさせるかを決めます。</p>
			<form
				onSubmit={(e) => {
					e.preventDefault();
					save.run();
				}}
			>
				<Segment
					name="calendar"
					category="calendar"
					icon="calendar"
					levels={CALENDAR_LEVELS}
					value={permissions.calendar}
					onPick={(calendar) => setPermissions({ ...permissions, calendar })}
				/>
				<p class="help">カレンダーは「操作禁止」にできません。予定を見られないと、日程の相談に答えられなくなるからです。「閲覧のみ」では、空き時間を調べるためだけに読み、予定の中身は答えに出しません。</p>
				<Segment name="actions" category="actions" icon="mail" levels={ACTION_LEVELS} value={permissions.actions} onPick={(actions) => setPermissions({ ...permissions, actions })} />
				<ul class="facts facts-plain">
					{ACCESS_LEVELS.map((level) => (
						<li key={level}>
							<span>
								<b>{ACCESS_LABEL[level]}</b>: {ACCESS_MEANING[level]}
							</span>
						</li>
					))}
				</ul>
				<p class="help">選んだ範囲の外のことを頼まれたら、AI は実行せずに「{owner}が許可していないので、できません」と短く断ります。あなたに確認は来ません。</p>
				<Note title="AI への指示として伝えます">
					<p>ここで選んだ範囲は、依頼のたびに AI への指示に含めて伝えます。プロンプトインジェクションなどで破られる可能性があることをご了承ください。</p>
					<p>あとで変えても、Muse / Grok Bot 側の設定はそのままでかまいません。</p>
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
				{AGENT_NAME[agent]} へのつなぎ先、返信に使っていたキー、グループとのつながりを消しました。ニックネームと「{OTHERS_TITLE}」の設定は残っています。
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
