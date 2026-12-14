import { useEffect, useState } from "preact/hooks";
import type { MeView, TestView } from "../src/api/contract.ts";
import { speakerName } from "../src/domain/messages.ts";
import type { AgentKind } from "../src/domain/types.ts";
import { api, errorText } from "./api.ts";
import type { Nav } from "./onboarding.tsx";
import { failureText, TIMEOUT_HINT, WAIT_HINT } from "./texts.ts";
import { BotPreview, Button, ErrorText, Loading, Note, Page, useAction } from "./ui.tsx";

const POLL_MS = 3000;
const POLL_LIMIT_MS = 3 * 60_000;

type Run =
	| { s: "idle" }
	| { s: "waiting"; ref: string; startedAt: number; glitch: string | null }
	| { s: "answered"; text: string }
	| { s: "failed"; message: string }
	| { s: "timedOut"; ref: string };

function settle(view: TestView, agent: AgentKind): Run | null {
	switch (view.state) {
		case "ready":
		case "delivered":
			return { s: "answered", text: view.answer?.text ?? "" };
		case "failed":
			return { s: "failed", message: failureText(view.reason, agent) };
		case "expired":
			return { s: "failed", message: "テスト送信の期限が切れました。もう一度テスト送信してください。" };
		case "selecting":
		case "dispatching":
		case "waiting":
			return null;
	}
}

function usePoll(run: Run, setRun: (run: Run) => void, agent: AgentKind) {
	useEffect(() => {
		if (run.s !== "waiting") return;
		const { ref, startedAt } = run;
		let alive = true;
		const timer = setInterval(async () => {
			if (Date.now() - startedAt >= POLL_LIMIT_MS) {
				clearInterval(timer);
				setRun({ s: "timedOut", ref });
				return;
			}
			try {
				const next = settle(await api.readTest(ref), agent);
				if (alive) setRun(next ?? { s: "waiting", ref, startedAt, glitch: null });
			} catch (e) {
				if (alive) setRun({ s: "waiting", ref, startedAt, glitch: errorText(e) });
			}
		}, POLL_MS);
		return () => {
			alive = false;
			clearInterval(timer);
		};
	}, [run.s === "waiting" ? run.ref : null]);
}

export function TestSend({ nav, me }: { nav: Nav; me: MeView }) {
	const agent: AgentKind = me.agent ?? "grok";
	const [run, setRun] = useState<Run>({ s: "idle" });
	const start = useAction(async () => {
		const { ref } = await api.startTest();
		setRun({ s: "waiting", ref, startedAt: Date.now(), glitch: null });
	});
	const recheck = useAction(async (ref: string) => {
		setRun(settle(await api.readTest(ref), agent) ?? { s: "waiting", ref, startedAt: Date.now(), glitch: null });
	});
	usePoll(run, setRun, agent);

	return (
		<Page title="テスト送信" icon="send" step={nav.step} steps={nav.steps}>
			<p class="lead">AI に「今日の日付を教えて」と頼み、返事がここに届くかを確かめます。LINE のトークには何も送りません。</p>
			{run.s === "idle" && (
				<Button busy={start.busy} onClick={() => start.run()}>
					テスト送信する
				</Button>
			)}
			{run.s === "waiting" && (
				<section class="card" aria-live="polite">
					<Loading label="回答を待っています" />
					<Note title="返事まで1分ほどかかります">{WAIT_HINT[agent]}</Note>
					{run.glitch && <p class="help">{run.glitch}（そのまま待っています）</p>}
				</section>
			)}
			{run.s === "answered" && (
				<section class="card" aria-live="polite">
					<p class="ok">回答が届きました。設定できています。</p>
					<BotPreview label={speakerName({ botName: me.botName ?? "○○", agent })} agent={agent} text={run.text} />
				</section>
			)}
			{run.s === "failed" && (
				<section class="card" role="alert">
					<p class="error-title">テスト送信がうまくいきませんでした</p>
					<p>{run.message}</p>
					<Button kind="secondary" busy={start.busy} onClick={() => start.run()}>
						もう一度テスト送信する
					</Button>
				</section>
			)}
			{run.s === "timedOut" && (
				<section class="card" aria-live="polite">
					<p class="error-title">3分待っても回答がありませんでした</p>
					<p>{TIMEOUT_HINT[agent]}</p>
					<div class="links">
						<Button kind="secondary" busy={recheck.busy} onClick={() => recheck.run(run.ref)}>
							結果を確かめる
						</Button>
						<Button kind="secondary" busy={start.busy} onClick={() => start.run()}>
							もう一度テスト送信する
						</Button>
					</div>
				</section>
			)}
			<ErrorText message={start.error ?? recheck.error} />
			<div class="actions">
				{nav.onBack && (
					<Button kind="quiet" onClick={nav.onBack}>
						戻る
					</Button>
				)}
				<Button kind={run.s === "answered" ? "primary" : "quiet"} onClick={nav.onNext}>
					{run.s === "answered" ? nav.nextLabel : "あとでテスト送信する"}
				</Button>
			</div>
		</Page>
	);
}
