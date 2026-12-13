import type { Permissions } from "../src/domain/permissions.ts";
import type { AgentKind } from "../src/domain/types.ts";
import { CONNECTOR_NAME, GROK_DECISION_LABEL, grokRules, museRules, permissionLine, REQUESTER_NOTE } from "./handoff.ts";
import { CopyField } from "./ui.tsx";

type Props = { permissions: Permissions; botName: string | null };

/**
 * The settings the owner makes on the agent's own screen. The dialog that stops an
 * operation they never allowed lives there, not here, so this card is shown both at the
 * end of the handoff and whenever the permissions change. Each agent also gets the one
 * sentence about whose requests its rules can hold, because that is where the two differ.
 */
export function AgentSetup({ kind, ...props }: Props & { kind: AgentKind }) {
	return kind === "grok" ? <GrokSetup {...props} /> : <MuseSetup {...props} />;
}

function GrokSetup({ permissions, botName }: Props) {
	const rules = grokRules(permissions, botName);
	return (
		<div class="stack">
			<p class="help">あなた以外からの依頼に許すこと: {permissionLine(permissions)}</p>
			<p>
				Grok Bot で Settings → General → Bot → Auto-review → Custom rules を開いて、ルールを{rules.length}
				つ入れます。1つのルールに1つの操作を書きます。
			</p>
			<ol class="plain-steps">
				{rules.map((rule) => (
					<li key={rule.action}>
						「When Grok Bot wants to」に次の文を貼り、「It should」で「{GROK_DECISION_LABEL[rule.decision]}」を選びます。
						<CopyField label={`貼り付ける文（${GROK_DECISION_LABEL[rule.decision]}）`} value={rule.action} prose />
					</li>
				))}
			</ol>
			<p class="help">{REQUESTER_NOTE.grok}</p>
		</div>
	);
}

function MuseSetup({ permissions }: Props) {
	return (
		<div class="stack">
			<p class="help">あなた以外からの依頼に許すこと: {permissionLine(permissions)}</p>
			<p>Muse で 設定 → コネクタ を開いて、権限を次のとおりにします。</p>
			<ul class="facts facts-plain">
				{museRules(permissions).map((rule) => (
					<li key={rule.connector}>
						<span>
							<b>{rule.connector}</b>: {rule.permission}
						</span>
					</li>
				))}
			</ul>
			<p class="help">{REQUESTER_NOTE.muse}</p>
			<p class="help">
				{CONNECTOR_NAME} の書き込みを「Ask」にすると、返信のたびに確認が届きます。確認したいのは、あなたが許可していない操作のほうです。
			</p>
		</div>
	);
}
