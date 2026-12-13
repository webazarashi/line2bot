import { render } from "preact";
import { useEffect, useState } from "preact/hooks";
import type { MeView } from "../src/api/contract.ts";
import { fitBotName } from "../src/domain/ids.ts";
import { AGENT_KINDS, type AgentKind } from "../src/domain/types.ts";
import { api, errorText, startSession } from "./api.ts";
import { GrokConnect, MuseConnect } from "./connect.tsx";
import { Home } from "./home.tsx";
import { devIdToken, devUserId, LIFF_ID, liffLogin } from "./login.ts";
import { AgentPick, Intro, type Nav, PermissionsPage, Profile, Unlinked } from "./onboarding.tsx";
import "./style.css";
import { TestSend } from "./test.tsx";
import { Button, ErrorText, Loading, Page, useAction } from "./ui.tsx";

type Step = "intro" | "agent" | "profile" | "permissions" | "connect" | "test" | "home" | "unlinked";
type Route = { next: Step; back?: Step; label: string };

// The counted steps. `intro`, where the owner agrees to the two documents, is the cover, so
// it carries no number.
const ONBOARDING: Step[] = ["profile", "permissions", "agent", "connect", "test"];

// The nickname goes first, because `PUT /api/me/name` is where the `users` row is born and
// every later save needs it. Permissions follow, because the agent picker, step 4 of connect
// and the prompt all spell out the rules that follow from them. The picker itself saves
// nothing, so it sits between the settings and the handoff that needs it.
const FIRST_RUN: Record<Step, Route> = {
	intro: { next: "profile", label: "はじめる" },
	profile: { next: "permissions", back: "intro", label: "保存して次へ" },
	permissions: { next: "agent", back: "profile", label: "保存して次へ" },
	agent: { next: "connect", back: "permissions", label: "次へ" },
	connect: { next: "test", back: "agent", label: "テスト送信へ" },
	test: { next: "home", back: "connect", label: "完了" },
	home: { next: "home", label: "" },
	unlinked: { next: "agent", label: "連携をはじめからやり直す" },
};

const FROM_HOME: Record<Step, Route> = {
	...FIRST_RUN,
	profile: { next: "home", back: "home", label: "保存する" },
	permissions: { next: "home", back: "home", label: "保存する" },
	agent: { next: "connect", back: "home", label: "次へ" },
	connect: { next: "test", back: "agent", label: "テスト送信へ" },
	test: { next: "home", back: "home", label: "完了" },
};

function Flow({ initial, suggestion }: { initial: MeView; suggestion: string }) {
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
			return <Profile nav={nav} me={me} suggestion={suggestion} onSaved={setMe} />;
		case "permissions":
			return <PermissionsPage nav={nav} me={me} onSaved={setMe} />;
		case "connect":
			return agent === "muse" ? <MuseConnect nav={nav} me={me} onMe={setMe} /> : <GrokConnect nav={nav} me={me} onMe={setMe} />;
		case "test":
			return <TestSend nav={nav} me={me} />;
		case "home":
			return (
				<Home
					me={me}
					onMe={setMe}
					links={{ profile: () => go("profile"), permissions: () => go("permissions"), connection: () => go("agent"), test: () => go("test"), unlinked: () => go("unlinked") }}
				/>
			);
		case "unlinked":
			// The first run starts over from the agent picker, not from home: there is no
			// connection to go back to.
			return (
				<Unlinked
					agent={agent}
					onRestart={() => {
						setFromHome(false);
						setStep("agent");
					}}
				/>
			);
	}
}

function DevLogin({ onToken }: { onToken: (idToken: string, displayName: string) => Promise<void> }) {
	const [userId, setUserId] = useState(devUserId);
	const login = useAction(() => onToken(devIdToken(userId.trim()), ""));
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

type Phase = { p: "boot" } | { p: "devLogin" } | { p: "failed"; message: string } | { p: "expired" } | { p: "ready"; me: MeView; suggestion: string };

function App() {
	const [phase, setPhase] = useState<Phase>({ p: "boot" });
	async function enter(idToken: string, displayName: string) {
		const { session } = await api.session(idToken);
		startSession(session, () => setPhase({ p: "expired" }));
		setPhase({ p: "ready", me: await api.me(), suggestion: fitBotName(displayName) });
	}
	useEffect(() => {
		if (!LIFF_ID) {
			setPhase({ p: "devLogin" });
			return;
		}
		liffLogin(LIFF_ID)
			.then((login) => (login ? enter(login.idToken, login.displayName) : undefined))
			.catch((e) => setPhase({ p: "failed", message: errorText(e) }));
	}, []);
	switch (phase.p) {
		case "boot":
			return (
				<main class="page page-center">
					<Loading label="LINEアカウント認証中" />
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
			return <Flow initial={phase.me} suggestion={phase.suggestion} />;
	}
}

const root = document.getElementById("app");
if (root) render(<App />, root);
