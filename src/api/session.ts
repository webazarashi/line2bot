import { signSession, verifySession } from "../crypto/seal.ts";
import type { LineUserId } from "../domain/ids.ts";
import type { LineApi } from "../line/api.ts";

export const SESSION_TTL_MS = 60 * 60 * 1000;

export type IssuedSession = { session: string; expiresAt: number };

export async function openSession(line: Pick<LineApi, "verifyIdToken">, sessionKey: string, idToken: string, now: number): Promise<IssuedSession | null> {
	const sub = await line.verifyIdToken(idToken);
	if (!sub) return null;
	const expiresAt = now + SESSION_TTL_MS;
	return { session: await signSession(sessionKey, { sub, exp: expiresAt }), expiresAt };
}

export async function sessionUser(request: Request, sessionKey: string, now: number): Promise<LineUserId | null> {
	const token = /^Bearer (\S+)$/.exec(request.headers.get("authorization") ?? "")?.[1];
	if (!token) return null;
	return (await verifySession(sessionKey, token, now))?.sub ?? null;
}
