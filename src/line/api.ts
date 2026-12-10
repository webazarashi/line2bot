import { z } from "zod";
import type { Config } from "../config.ts";
import type { ClaimedReplyToken, LineGroupId, LineMessageId, LineUserId } from "../domain/ids.ts";
import type { LineMessage } from "../domain/messages.ts";
import { zLineMessageId, zLineUserId } from "../schemas.ts";

export type ReplyResult = { ok: true; sentMessageIds: LineMessageId[] } | { ok: false; status: number };
export type GroupSummary = { name: string; pictureUrl: string | null };

export interface LineApi {
	reply(token: ClaimedReplyToken, messages: LineMessage[]): Promise<ReplyResult>;
	loading(userId: LineUserId, seconds: number): Promise<void>;
	memberExists(groupId: LineGroupId, userId: LineUserId): Promise<boolean | null>;
	groupSummary(groupId: LineGroupId): Promise<GroupSummary | "gone" | null>;
	verifyIdToken(idToken: string): Promise<LineUserId | null>;
}

const replyResponse = z.object({ sentMessages: z.array(z.object({ id: zLineMessageId })) });
const summaryResponse = z.object({ groupName: z.string(), pictureUrl: z.string().optional() });
const verifyResponse = z.object({ sub: zLineUserId, aud: z.string() });

type LineApiConfig = Pick<Config, "channelToken" | "lineApiBase" | "lineLoginBase" | "miniappChannelId">;

const LINE_TIMEOUT_MS = 8_000;
const timeout = () => AbortSignal.timeout(LINE_TIMEOUT_MS);

export function createLineApi(config: LineApiConfig): LineApi {
	const auth = { Authorization: `Bearer ${config.channelToken}` };
	const json = { ...auth, "Content-Type": "application/json" };
	const api = (path: string) => `${config.lineApiBase}${path}`;

	return {
		async reply(token, messages) {
			const res = await fetch(api("/v2/bot/message/reply"), {
				method: "POST",
				headers: json,
				body: JSON.stringify({ replyToken: token, messages }),
				signal: timeout(),
			});
			if (!res.ok) return { ok: false, status: res.status };
			const body = replyResponse.safeParse(await res.json().catch(() => null));
			return { ok: true, sentMessageIds: body.success ? body.data.sentMessages.map((m) => m.id) : [] };
		},

		async loading(userId, seconds) {
			await fetch(api("/v2/bot/chat/loading/start"), {
				method: "POST",
				headers: json,
				body: JSON.stringify({ chatId: userId, loadingSeconds: seconds }),
				signal: timeout(),
			});
		},

		async memberExists(groupId, userId) {
			const res = await fetch(api(`/v2/bot/group/${groupId}/member/${userId}`), { headers: auth, signal: timeout() }).catch(() => null);
			if (!res) return null;
			if (res.status === 404) return false;
			return res.ok ? true : null;
		},

		async groupSummary(groupId) {
			const res = await fetch(api(`/v2/bot/group/${groupId}/summary`), { headers: auth, signal: timeout() });
			if (res.status === 404) return "gone";
			if (!res.ok) return null;
			const body = summaryResponse.safeParse(await res.json().catch(() => null));
			return body.success ? { name: body.data.groupName, pictureUrl: body.data.pictureUrl ?? null } : null;
		},

		async verifyIdToken(idToken) {
			const res = await fetch(`${config.lineLoginBase}/oauth2/v2.1/verify`, {
				method: "POST",
				headers: { "Content-Type": "application/x-www-form-urlencoded" },
				body: new URLSearchParams({ id_token: idToken, client_id: config.miniappChannelId }),
				signal: timeout(),
			});
			if (!res.ok) return null;
			const body = verifyResponse.safeParse(await res.json().catch(() => null));
			return body.success && body.data.aud === config.miniappChannelId ? body.data.sub : null;
		},
	};
}
