import { useEffect, useId, useRef, useState } from "preact/hooks";
import { GROUP_PROMPT_MAX, type GroupView, type MeView } from "../src/api/contract.ts";
import { api } from "./api.ts";
import { AGENT_NAME, APPROVAL_CHOICE, SERVICE_NAME } from "./handoff.ts";
import { WAKE_FAILURE } from "./texts.ts";
import { BotPreview, Button, ErrorText, Loading, Note, Page, useAction } from "./ui.tsx";

export type HomeLinks = { profile: () => void; approval: () => void; connection: () => void; test: () => void };

function PromptEditor({ group, onSaved }: { group: GroupView; onSaved: (prompt: string | null) => void }) {
	const id = useId();
	const [text, setText] = useState(group.groupPrompt ?? "");
	const [savedAt, setSavedAt] = useState<number | null>(null);
	const dirty = text.trim() !== (group.groupPrompt ?? "");
	const save = useAction(async () => {
		const prompt = text.trim() || null;
		await api.patchGroup(group.groupId, { groupPrompt: prompt });
		onSaved(prompt);
		setSavedAt(Date.now());
	});
	const length = [...text].length;
	return (
		<form
			class="field"
			onSubmit={(e) => {
				e.preventDefault();
				save.run();
			}}
		>
			<label class="sr-only" for={`${id}-prompt`}>
				このグループでの指示
			</label>
			<p class="help" id={`${id}-help`}>
				共通の設定より優先して、依頼といっしょに AI へ伝えます。例: 敬語で、短く答えて
			</p>
			<textarea
				id={`${id}-prompt`}
				name="groupPrompt"
				rows={3}
				maxLength={GROUP_PROMPT_MAX}
				value={text}
				aria-describedby={`${id}-help ${id}-count`}
				onInput={(e) => {
					setText(e.currentTarget.value);
					setSavedAt(null);
				}}
			/>
			<div class="field-foot">
				<span id={`${id}-count`} class="counter">
					{length}/{GROUP_PROMPT_MAX}
				</span>
				{savedAt && !dirty && <span class="ok">保存しました</span>}
				<Button type="submit" kind="secondary" busy={save.busy} disabled={!dirty}>
					指示を保存
				</Button>
			</div>
			<ErrorText message={save.error} />
		</form>
	);
}

function GroupIcon({ url }: { url: string | null }) {
	const [broken, setBroken] = useState(false);
	if (!url || broken) return <span class="group-icon group-icon-empty" aria-hidden="true" />;
	return <img class="group-icon" src={url} alt="" width={44} height={44} onError={() => setBroken(true)} />;
}

function GroupCard({ group, onChange, onRemoved }: { group: GroupView; onChange: (group: GroupView) => void; onRemoved: () => void }) {
	const id = useId();
	const dialog = useRef<HTMLDialogElement>(null);
	const name = group.name ?? "名前を取得できなかったグループ";
	const toggle = useAction(async (enabled: boolean) => {
		onChange({ ...group, enabled });
		try {
			await api.patchGroup(group.groupId, { enabled });
		} catch (e) {
			onChange({ ...group, enabled: !enabled });
			throw e;
		}
	});
	const unlink = useAction(async () => {
		await api.unlinkGroup(group.groupId);
		onRemoved();
	});
	return (
		<li class="group">
			<div class="group-head">
				<GroupIcon url={group.iconUrl} />
				<h3 class="group-name">{name}</h3>
				<label class="switch-label">
					<span class="sr-only">{name} で使う</span>
					<input
						class="switch"
						type="checkbox"
						role="switch"
						checked={group.enabled}
						disabled={toggle.busy}
						onChange={(e) => toggle.run(e.currentTarget.checked)}
					/>
				</label>
			</div>
			<p class="help">{group.enabled ? "このグループで「@bot」と呼ばれると、あなたの bot が候補に出ます。" : "このグループでは、あなたの bot は答えません。"}</p>
			<ErrorText message={toggle.error} />
			<details class="prompt">
				<summary>
					<span class="prompt-title">このグループでの指示</span>
					<span class="prompt-value">{group.groupPrompt ?? "なし"}</span>
				</summary>
				<PromptEditor group={group} onSaved={(groupPrompt) => onChange({ ...group, groupPrompt })} />
			</details>
			<Button kind="danger" busy={unlink.busy} onClick={() => dialog.current?.showModal()}>
				つながりを解除
			</Button>
			<ErrorText message={unlink.error} />
			<dialog
				ref={dialog}
				class="confirm"
				aria-labelledby={`${id}-title`}
				onClose={() => {
					const choice = dialog.current?.returnValue;
					if (dialog.current) dialog.current.returnValue = "";
					if (choice === "unlink") unlink.run();
				}}
			>
				<h2 id={`${id}-title`}>「{name}」とのつながりを解除しますか？</h2>
				<p>このグループの指示も消えます。またこのグループで「@bot」と呼ぶと、もう一度つながります。しばらく止めたいだけなら、スイッチをオフにしてください。</p>
				<form method="dialog" class="actions">
					<button type="submit" class="btn btn-quiet" value="cancel" autofocus>
						やめる
					</button>
					<button type="submit" class="btn btn-danger" value="unlink">
						解除する
					</button>
				</form>
			</dialog>
		</li>
	);
}

function Groups() {
	const [groups, setGroups] = useState<GroupView[] | null>(null);
	const load = useAction(async () => setGroups(await api.groups()));
	useEffect(() => {
		load.run();
	}, []);
	const replace = (next: GroupView) => setGroups((all) => all?.map((g) => (g.groupId === next.groupId ? next : g)) ?? null);
	const remove = (groupId: string) => setGroups((all) => all?.filter((g) => g.groupId !== groupId) ?? null);
	return (
		<section class="groups" aria-labelledby="groups-title" aria-busy={load.busy ? "true" : "false"}>
			<h2 id="groups-title">つながっているグループ</h2>
			<p class="help">24時間のあいだに bot を呼んだグループだけが出ます。24時間やり取りがないと、つながりとグループの指示は消えます。</p>
			{groups === null && load.busy && <Loading label="グループを読み込んでいます" />}
			{load.error && (
				<div>
					<ErrorText message={load.error} />
					<Button kind="secondary" onClick={() => load.run()}>
						もう一度読み込む
					</Button>
				</div>
			)}
			{groups?.length === 0 && (
				<p class="empty">まだありません。グループに公式アカウントを招待して「@bot」と呼ぶと、ここに出ます。</p>
			)}
			{groups && groups.length > 0 && (
				<ul class="group-list">
					{groups.map((group) => (
						<GroupCard key={group.groupId} group={group} onChange={replace} onRemoved={() => remove(group.groupId)} />
					))}
				</ul>
			)}
		</section>
	);
}

function WakeFailureNote({ failure, onFix }: { failure: NonNullable<MeView["wakeFailure"]>; onFix: () => void }) {
	const text = WAKE_FAILURE[failure.reason];
	const at = new Date(failure.at).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
	return (
		<Note tone="warn" title={text.title}>
			<p>
				{at} の依頼を AI に届けられませんでした。{text.fix}
			</p>
			<Button kind="secondary" onClick={onFix}>
				連携をやり直す
			</Button>
		</Note>
	);
}

export function Home({ me, links }: { me: MeView; links: HomeLinks }) {
	return (
		<Page title={SERVICE_NAME}>
			{me.wakeFailure && <WakeFailureNote failure={me.wakeFailure} onFix={links.connection} />}
			<section class="card">
				<BotPreview label={`${me.botName ?? "○○"}さんのbot`} text={me.agent ? `${AGENT_NAME[me.agent]} とつながっています。` : "まだ AI とつながっていません。"} />
				<div class="links">
					<Button kind="secondary" onClick={links.profile}>
						あなたの名前と権限
					</Button>
					<Button kind="secondary" onClick={links.approval}>
						返信する前の確認
					</Button>
					<Button kind="secondary" onClick={links.connection}>
						連携をやり直す
					</Button>
					<Button kind="secondary" onClick={links.test}>
						テスト送信
					</Button>
				</div>
				<p class="help">返信する前の確認: {APPROVAL_CHOICE[me.approval].title}</p>
			</section>
			<Groups />
		</Page>
	);
}
