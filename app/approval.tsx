import { useRef, useState } from "preact/hooks";
import type { MeView } from "../src/api/contract.ts";
import { APPROVAL_MODES, type ApprovalMode } from "../src/domain/approval.ts";
import { api } from "./api.ts";
import { APPROVAL_CHOICE, SERVICE_NAME } from "./handoff.ts";
import type { Nav } from "./onboarding.tsx";
import { Button, ErrorText, Note, Page, useAction } from "./ui.tsx";

/**
 * The owner's one decision about confirmation. Their agent is what actually holds a
 * reply, so this screen only records what they want; the connect screen then asks them
 * to set that up in Grok Bot or Muse, and the handoff prompt says the same thing.
 *
 * What line2bot guarantees on its own does not depend on this choice: a request from
 * anyone but the owner can only be answered through the send tool named for it, so the
 * path left unconfirmed under the default stays reachable only by the owner.
 */
export function Approval({ nav, me, onMe }: { nav: Nav; me: MeView; onMe: (me: MeView) => void }) {
	const [approval, setApproval] = useState<ApprovalMode>(me.approval);
	const dialog = useRef<HTMLDialogElement>(null);
	const save = useAction(async () => {
		onMe(await api.saveApproval({ approval }));
		nav.onNext();
	});
	const submit = () => (approval === "never" ? dialog.current?.showModal() : save.run());
	return (
		<Page title="返信する前に確認する？" step={nav.step} steps={nav.steps}>
			<p class="lead">
				LINE に返信が送られる前に、あなたの確認を挟むかどうかを選びます。確認は Grok Bot や Muse の画面に届きます。この設定はあとから変えられます。
			</p>
			<form
				onSubmit={(e) => {
					e.preventDefault();
					submit();
				}}
			>
				<fieldset class="choices">
					<legend class="sr-only">確認のしかた</legend>
					{APPROVAL_MODES.map((mode) => (
						<label class="choice" key={mode}>
							<input type="radio" name="approval" value={mode} checked={approval === mode} onChange={() => setApproval(mode)} />
							<span class="choice-body">
								<span class="choice-title">{APPROVAL_CHOICE[mode].title}</span>
								<span class="choice-text">{APPROVAL_CHOICE[mode].detail}</span>
							</span>
						</label>
					))}
				</fieldset>
				{approval === "never" && (
					<Note tone="warn" title="確認がなくなります">
						{APPROVAL_CHOICE.never.detail}
					</Note>
				)}
				<Note title="ほかの人の依頼が、確認なしで通ることはありません">
					<p>
						誰が依頼したかは{SERVICE_NAME}のサーバーが決めます。ほかの人の依頼への返信は、「ほかの人の依頼」用の送信ツールでしか送れません。AI
						がもう一方のツールを使っても、サーバーが断ります。
					</p>
				</Note>
				<ErrorText message={save.error} />
				<div class="actions">
					{nav.onBack && (
						<Button kind="quiet" onClick={nav.onBack}>
							戻る
						</Button>
					)}
					<Button type="submit" busy={save.busy}>
						{nav.nextLabel}
					</Button>
				</div>
			</form>
			<dialog
				ref={dialog}
				class="confirm"
				aria-labelledby="approval-confirm-title"
				onClose={() => {
					const choice = dialog.current?.returnValue;
					if (dialog.current) dialog.current.returnValue = "";
					if (choice === "accept") save.run();
				}}
			>
				<h2 id="approval-confirm-title">確認なしで返信しますか？</h2>
				<p>{APPROVAL_CHOICE.never.detail}</p>
				<p>グループに入れている bot は、あなたが見ていないあいだにも答えます。</p>
				<form method="dialog" class="actions">
					<button type="submit" class="btn btn-quiet" value="cancel" autofocus>
						やめる
					</button>
					<button type="submit" class="btn btn-danger" value="accept">
						確認なしにする
					</button>
				</form>
			</dialog>
		</Page>
	);
}
