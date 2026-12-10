import type { ComponentChildren } from "preact";
import { useEffect, useId, useRef, useState } from "preact/hooks";
import { BOT_ICON_PATH } from "../src/domain/messages.ts";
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

export function Page(props: { title: string; step?: number; steps?: number; children: ComponentChildren }) {
	const heading = useRef<HTMLHeadingElement>(null);
	useEffect(() => {
		heading.current?.focus();
		window.scrollTo({ top: 0 });
	}, [props.title]);
	return (
		<main class="page">
			{props.step !== undefined && props.steps !== undefined && <progress class="progress" max={props.steps} value={props.step} aria-label="設定の進み具合" />}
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
			<pre class="copy-value" tabIndex={0} aria-labelledby={labelId}>
				{props.value}
			</pre>
		</div>
	);
}

export function BotPreview(props: { label: string; text: string }) {
	return (
		<div class="preview" aria-label="トークでの見え方">
			<img class="avatar" src={BOT_ICON_PATH} alt="" width={40} height={40} />
			<div class="preview-body">
				<span class="preview-name">{props.label}</span>
				<p class="bubble">{props.text}</p>
			</div>
		</div>
	);
}
