import type { AgentKind } from "../src/domain/types.ts";
import { GROK_ALLOW, GROK_RULES, MUSE_RULES, SETUP_NOTE } from "./handoff.ts";
import { CopyField } from "./ui.tsx";

/**
 * The settings the owner makes on the agent's own screen, the same for everyone. The setup
 * prompt already asks the agent to make them; this is for checking them by hand.
 */
export function AgentSetup({ kind }: { kind: AgentKind }) {
	return kind === "grok" ? <GrokSetup /> : <MuseSetup />;
}

function GrokSetup() {
	return (
		<div class="stack">
			<p>
				Grok Bot で Settings → General → Bot → Auto-review → Custom rules を開いて、次の{GROK_RULES.length}
				つを入れます。どれも「It should」は「{GROK_ALLOW}」です。「Ask first」のルールは入れません。
			</p>
			<ol class="plain-steps">
				{GROK_RULES.map((rule) => (
					<li key={rule}>
						<CopyField label="「When Grok Bot wants to」に貼る文" value={rule} prose />
					</li>
				))}
			</ol>
			<p class="help">{SETUP_NOTE.grok}</p>
		</div>
	);
}

function MuseSetup() {
	return (
		<div class="stack">
			<p>Muse で 設定 → コネクタ を開いて、権限を次のとおりにします。</p>
			<ul class="facts facts-plain">
				{MUSE_RULES.map((rule) => (
					<li key={rule.connector}>
						<span>
							<b>{rule.connector}</b>: {rule.permission}
						</span>
					</li>
				))}
			</ul>
			<p class="help">{SETUP_NOTE.muse}</p>
		</div>
	);
}
