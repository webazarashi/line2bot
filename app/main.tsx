import { render } from "preact";
import { useEffect, useState } from "preact/hooks";
import type { MeView } from "../src/api/contract.ts";
import { AGENT_KINDS, type AgentKind } from "../src/domain/types.ts";
import { api, errorText, startSession } from "./api.ts";
import { Approval } from "./approval.tsx";
import { GrokConnect, MuseConnect } from "./connect.tsx";
import { Home } from "./home.tsx";
import { devIdToken, devUserId, LIFF_ID, liffIdToken } from "./login.ts";
import { AgentPick, Intro, type Nav, Profile } from "./onboarding.tsx";
import "./style.css";
import { TestSend } from "./test.tsx";
import { Button, ErrorText, Loading, Page, useAction } from "./ui.tsx";

type Step = "intro" | "agent" | "profile" | "approval" | "connect" | "test" | "home";
type Route = { next: Step; back?: Step; label: string };

const ONBOARDING: Step[] = ["intro", "agent", "profile", "approval", "connect", "test"];

// The approval choice comes before connect, because step 4 of connect and the prompt in
// step 1 both spell out what the owner picked here.
const FIRST_RUN: Record<Step, Route> = {
	intro: { next: "agent", label: "はじめる" },
	agent: { next: "profile", back: "intro", label: "次へ" },
	profile: { next: "approval", back: "agent", label: "保存して次へ" },
	approval: { next: "connect", back: "profile", label: "保存して次へ" },
	connect: { next: "test", back: "approval", label: "テスト送信へ" },
	test: { next: "home", back: "connect", label: "完了" },
	home: { next: "home", label: "" },
};

const FROM_HOME: Record<Step, Route> = {
	...FIRST_RUN,
	agent: { next: "connect", back: "home", label: "次へ" },
	profile: { next: "home", back: "home", label: "保存する" },
	approval: { next: "home", back: "home", label: "保存する" },
	connect: { next: "test", back: "agent", label: "テスト送信へ" },
	test: { next: "home", back: "home", label: "完了" },
};

function Flow({ initial }: { initial: MeView }) {
	const [me, setMe] = useState(initial);
	const [step, setStep] = useState<Step>(initial.connected ? "home" : "intro");
	const [fromHome, setFromHome] = useState(initial.connected);
	const [agent, setAgent] = useState<AgentKind>(initial.agent ?? AGENT_KINDS[0]);
	const routes = fromHome ? FROM_HOME : FIRST_RUN;
	const route = routes[step];
	const go = (next: Step) => {
		if (next === "home") setFromHome(true);
		setStep(next);
	};
	const position = ONBOARDING.indexOf(step);
	const back = route.back;
	const nav: Nav = {
		step: fromHome || position < 0 ? undefined : position + 1,
		steps: fromHome ? undefined : ONBOARDING.length,
		nextLabel: route.label,
		onNext: () => go(route.next),
		onBack: back ? () => go(back) : undefined,
	};
	switch (step) {
		case "intro":
			return <Intro nav={nav} />;
		case "agent":
			return <AgentPick nav={nav} agent={agent} onPick={setAgent} />;
		case "profile":
			return <Profile nav={nav} me={me} onSaved={setMe} />;
		case "approval":
			return <Approval nav={nav} me={me} onMe={setMe} />;
		case "connect":
			return agent === "muse" ? <MuseConnect nav={nav} me={me} onMe={setMe} /> : <GrokConnect nav={nav} me={me} onMe={setMe} />;
		case "test":
			return <TestSend nav={nav} me={me} />;
		case "home":
			return <Home me={me} links={{ profile: () => go("profile"), approval: () => go("approval"), connection: () => go("agent"), test: () => go("test") }} />;
	}
}

function DevLogin({ onToken }: { onToken: (idToken: string) => Promise<void> }) {
	const [userId, setUserId] = useState(devUserId);
	const login = useAction(() => onToken(devIdToken(userId.trim())));
	return (
		<Page title="開発用ログイン">
			<p class="lead">VITE_LIFF_ID が無いので、LINE を使わずにログインします。偽の LINE が受け付ける ID トークン idt:&lt;userId&gt; を送ります。</p>
			<form
				class="stack"
				onSubmit={(e) => {
					e.preventDefault();
					login.run();
				}}
			>
				<div class="field">
					<label for="dev-user">LINE の userId</label>
					<input
						id="dev-user"
						name="userId"
						value={userId}
						pattern="U[0-9a-f]{32}"
						autocomplete="off"
						spellcheck={false}
						required
						onInput={(e) => setUserId(e.currentTarget.value)}
					/>
				</div>
				<ErrorText message={login.error} />
				<Button type="submit" busy={login.busy}>
					ログイン
				</Button>
			</form>
		</Page>
	);
}

type Phase = { p: "boot" } | { p: "devLogin" } | { p: "failed"; message: string } | { p: "expired" } | { p: "ready"; me: MeView };

function App() {
	const [phase, setPhase] = useState<Phase>({ p: "boot" });
	async function enter(idToken: string) {
		const { session } = await api.session(idToken);
		startSession(session, () => setPhase({ p: "expired" }));
		setPhase({ p: "ready", me: await api.me() });
	}
	useEffect(() => {
		if (!LIFF_ID) {
			setPhase({ p: "devLogin" });
			return;
		}
		liffIdToken(LIFF_ID)
			.then((idToken) => (idToken ? enter(idToken) : undefined))
			.catch((e) => setPhase({ p: "failed", message: errorText(e) }));
	}, []);
	switch (phase.p) {
		case "boot":
			return (
				<main class="page page-center">
					<Loading label="LINE で確かめています" />
				</main>
			);
		case "devLogin":
			return <DevLogin onToken={enter} />;
		case "failed":
		case "expired":
			return (
				<Page title={phase.p === "expired" ? "ログインの有効期限が切れました" : "開けませんでした"}>
					<p>{phase.p === "failed" ? phase.message : "1時間たつとログインし直しが必要です。"}</p>
					<Button onClick={() => location.reload()}>開き直す</Button>
				</Page>
			);
		case "ready":
			return <Flow initial={phase.me} />;
	}
}

const root = document.getElementById("app");
if (root) render(<App />, root);
