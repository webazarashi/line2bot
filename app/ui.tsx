import type { ComponentChildren } from "preact";
import { useEffect, useId, useRef, useState } from "preact/hooks";
import { AGENT_ICON_PATH, BOT_ICON_PATH } from "../src/domain/messages.ts";
import type { AgentKind } from "../src/domain/types.ts";
import { errorText } from "./api.ts";

export function useAction<A extends unknown[], R>(fn: (...args: A) => Promise<R>) {
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	async function run(...args: A): Promise<R | undefined> {
		setBusy(true);
		setError(null);
		try {
			return await fn(...args);
		} catch (e) {
			setError(errorText(e));
			return undefined;
		} finally {
			setBusy(false);
		}
	}
	return { run, busy, error, setError };
}

/** One table of line icons. Every screen and every fact picks its mark from here. */
const ICON_PATHS = {
	shield: ["M12 3l7 3v5c0 4.4-2.9 7.8-7 9-4.1-1.2-7-4.6-7-9V6z"],
	calendar: ["M4 6h16v14H4z", "M8 3v4", "M16 3v4", "M4 10h16"],
	mail: ["M3 6h18v12H3z", "m3 7 9 6 9-6"],
	sparkle: ["M12 3l2 5 5 2-5 2-2 5-2-5-5-2 5-2z"],
	person: ["M12 4a4 4 0 1 0 0 8 4 4 0 1 0 0-8", "M5 20a7 7 0 0 1 14 0"],
	link: ["M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1", "M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"],
	send: ["M21 3 10.5 13.5", "M21 3l-7 18-3.5-7.5L3 10z"],
	trash: ["M4 7h16", "M10 11v6", "M14 11v6", "M6 7l1 13h10l1-13", "M9 7V4h6v3"],
} as const;

export type IconName = keyof typeof ICON_PATHS;

export function Icon({ name }: { name: IconName }) {
	return (
		<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
			{ICON_PATHS[name].map((d) => (
				<path key={d} d={d} />
			))}
		</svg>
	);
}

export function Page(props: { title: string; icon?: IconName; step?: number; steps?: number; children: ComponentChildren }) {
	const heading = useRef<HTMLHeadingElement>(null);
	useEffect(() => {
		heading.current?.focus();
		window.scrollTo({ top: 0 });
	}, [props.title]);
	return (
		/* Named, because the documents the intro opens in an iframe bring their own `main`
		   and two unnamed ones are the same landmark twice over. */
		<main class="page" aria-label={props.title}>
			{/* The badge belongs to the counted first run. Opened from home the same screen has
			    no step, so the mark would hang there alone with nothing to mark. */}
			{props.icon && props.step !== undefined && props.steps !== undefined && (
				<div class="step-head">
					<span class="step-badge">
						<Icon name={props.icon} />
					</span>
					<span class="step-count">
						ステップ {props.step} / {props.steps}
					</span>
				</div>
			)}
			<h1 ref={heading} tabIndex={-1}>
				{props.title}
			</h1>
			{props.children}
		</main>
	);
}

export function Button(props: {
	children: ComponentChildren;
	onClick?: () => void;
	type?: "button" | "submit";
	kind?: "primary" | "secondary" | "danger" | "quiet";
	busy?: boolean;
	disabled?: boolean;
}) {
	return (
		<button
			type={props.type ?? "button"}
			class={`btn btn-${props.kind ?? "primary"}`}
			onClick={props.onClick}
			disabled={props.disabled || props.busy}
			aria-busy={props.busy ? "true" : undefined}
		>
			{props.busy && <span class="busy-ring" aria-hidden="true" />}
			{props.children}
		</button>
	);
}

export function ErrorText({ message }: { message: string | null }) {
	return (
		<p class="error" role="alert">
			{message}
		</p>
	);
}

export function Note(props: { tone?: "info" | "warn"; title?: string; children: ComponentChildren }) {
	return (
		<div class={`note note-${props.tone ?? "info"}`}>
			{props.title && <p class="note-title">{props.title}</p>}
			<div>{props.children}</div>
		</div>
	);
}

export function Loading({ label }: { label: string }) {
	return (
		<p class="loading" role="status">
			<span class="spinner" aria-hidden="true" />
			<span>{label}</span>
		</p>
	);
}

function legacyCopy(text: string): boolean {
	const previousFocus = document.activeElement;
	const field = Object.assign(document.createElement("textarea"), { value: text });
	field.setAttribute("readonly", "");
	field.style.cssText = "position:fixed;inset-block-start:0;opacity:0";
	document.body.append(field);
	field.select();
	try {
		return document.execCommand("copy");
	} finally {
		field.remove();
		if (previousFocus instanceof HTMLElement) previousFocus.focus({ preventScroll: true });
	}
}

async function copyText(text: string): Promise<boolean> {
	try {
		await navigator.clipboard.writeText(text);
		return true;
	} catch {
		return legacyCopy(text);
	}
}

export function CopyField(props: { label: string; value: string; secret?: boolean; prose?: boolean; code?: boolean }) {
	const labelId = useId();
	const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
	const timer = useRef<number | undefined>(undefined);
	useEffect(() => () => clearTimeout(timer.current), []);
	async function copy() {
		clearTimeout(timer.current);
		setState((await copyText(props.value)) ? "copied" : "failed");
		timer.current = window.setTimeout(() => setState("idle"), 2400);
	}
	return (
		<div class={`copy${props.secret ? " copy-secret" : ""}${props.prose ? " copy-prose" : ""}${props.code ? " copy-code" : ""}`}>
			<div class="copy-head">
				<span id={labelId} class="copy-label">
					{props.label}
				</span>
				<span class="copy-status" role="status" data-state={state}>
					{state === "copied" ? "コピーしました" : state === "failed" ? "コピーできませんでした。長押しで選んでください" : ""}
				</span>
				<button type="button" class="copy-btn" data-state={state} onClick={copy} aria-describedby={labelId}>
					コピー
				</button>
			</div>
			{/* A plain pre may not carry a name; read-only text to copy is what a read-only textbox is. */}
			<pre class="copy-value" tabIndex={0} role="textbox" aria-readonly="true" aria-multiline="true" aria-labelledby={labelId}>
				{props.value}
			</pre>
		</div>
	);
}

/** The other place the nickname shows up: the chooser LINE puts in a group. */
export function ChooserPreview({ label }: { label: string }) {
	return (
		/* `group`, because a plain div may not carry a name of its own. */
		<div class="preview preview-plain" role="group" aria-label="グループで誰の AI か聞くボタンの見え方">
			<div class="preview-body">
				<p class="bubble">誰の AI で答える？</p>
				<span class="chooser-button">{label}</span>
			</div>
		</div>
	);
}

/**
 * A message bubble as LINE draws it, with the avatar of the AI that answers (line2bot's own
 * before one is chosen). `from` is the official account's name, which LINE appends to a
 * substituted display name itself; leaving it off gives a plain bubble for screens that are
 * not claiming to show LINE exactly.
 */
export function BotPreview(props: { label: string; agent: AgentKind | null; text: string; from?: string }) {
	return (
		<div class="preview" role="group" aria-label="トークでの見え方">
			<img class="avatar" src={props.agent ? AGENT_ICON_PATH[props.agent] : BOT_ICON_PATH} alt="" width={40} height={40} />
			<div class="preview-body">
				<span class="preview-name">
					{props.label}
					{props.from && <span class="preview-from"> from '{props.from}'</span>}
				</span>
				<p class="bubble">{props.text}</p>
			</div>
		</div>
	);
}
