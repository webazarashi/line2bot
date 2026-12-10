export type RetentionMode = "strict" | "relaxed";

export const GROUP_LINK_TTL_MS = 23 * 60 * 60 * 1000;

export function parseRetentionMode(s: string): RetentionMode | null {
	return s === "strict" || s === "relaxed" ? s : null;
}

export function groupExpiry(observedAt: number, mode: RetentionMode): number | null {
	return mode === "strict" ? observedAt + GROUP_LINK_TTL_MS : null;
}
