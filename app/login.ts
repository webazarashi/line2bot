export const LIFF_ID = import.meta.env.VITE_LIFF_ID || null;

// The edge path always serves the newest 2.x. Fixed CDN paths for 2.20.0–2.31.0 answer 403 since 2026-11-25.
const LIFF_SDK = "https://static.line-scdn.net/liff/edge/2/sdk.js";

function loadLiff(): Promise<Liff> {
	return new Promise((resolve, reject) => {
		const script = document.createElement("script");
		script.src = LIFF_SDK;
		script.onload = () => (window.liff ? resolve(window.liff) : reject(new Error("LIFF SDK did not load")));
		script.onerror = () => reject(new Error("LIFF SDK did not load"));
		document.head.append(script);
	});
}

/**
 * The display name only ever opens the nickname field, so a profile LINE will not hand
 * over costs nothing: the field starts empty and the owner types their own.
 */
export type LiffLogin = { idToken: string; displayName: string };

export async function liffLogin(liffId: string): Promise<LiffLogin | null> {
	const liff = await loadLiff();
	await liff.init({ liffId });
	if (!liff.isLoggedIn()) {
		liff.login({ redirectUri: location.href });
		return null;
	}
	const idToken = liff.getIDToken();
	if (!idToken) throw new Error("LIFF returned no ID token");
	const profile = await liff.getProfile().catch(() => null);
	return { idToken, displayName: profile?.displayName ?? "" };
}

const DEV_USER_KEY = "line2bot.devUser";

export function devUserId(): string {
	const saved = localStorage.getItem(DEV_USER_KEY);
	if (saved && /^U[0-9a-f]{32}$/.test(saved)) return saved;
	const hex = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
	return `U${hex}`;
}

export function devIdToken(userId: string): string {
	localStorage.setItem(DEV_USER_KEY, userId);
	return `idt:${userId}`;
}
