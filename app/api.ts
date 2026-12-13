import type {
	ApiErrorBody,
	ConnectionInput,
	GroupPatch,
	GroupView,
	HandoffInput,
	HandoffView,
	MeView,
	NameInput,
	PermissionsInput,
	RelayCodeView,
	SessionView,
	TestStartView,
	TestView,
} from "../src/api/contract.ts";

export class ApiFailure extends Error {
	constructor(
		readonly status: number,
		readonly code: string,
		readonly field?: string,
	) {
		super(code);
	}
}

let session: string | null = null;
let onExpired = () => {};

export function startSession(token: string, expired: () => void): void {
	session = token;
	onExpired = expired;
}

async function call(method: string, path: string, body?: unknown): Promise<Response> {
	const headers: Record<string, string> = {};
	if (session) headers.authorization = `Bearer ${session}`;
	if (body !== undefined) headers["content-type"] = "application/json";
	let res: Response;
	try {
		res = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
	} catch {
		throw new ApiFailure(0, "network");
	}
	if (res.ok) return res;
	const error: Partial<ApiErrorBody> = await res.json().catch(() => ({}));
	if (error.error === "unauthorized") onExpired();
	throw new ApiFailure(res.status, error.error ?? `http_${res.status}`, error.field);
}

async function json<T>(method: string, path: string, body?: unknown): Promise<T> {
	return (await call(method, path, body)).json();
}

export const api = {
	session: (idToken: string) => json<SessionView>("POST", "/api/session", { idToken }),
	me: () => json<MeView>("GET", "/api/me"),
	saveName: (input: NameInput) => json<MeView>("PUT", "/api/me/name", input),
	savePermissions: (input: PermissionsInput) => json<MeView>("PUT", "/api/me/permissions", input),
	saveConnection: (input: ConnectionInput) => json<MeView>("PUT", "/api/me/connection", input),
	unlinkConnection: async () => void (await call("DELETE", "/api/me/connection")),
	issueHandoffKeys: (input: HandoffInput) => json<HandoffView>("POST", "/api/me/mcp-token", input),
	relayCode: () => json<RelayCodeView>("GET", "/api/me/relay-inbox"),
	startTest: () => json<TestStartView>("POST", "/api/me/test"),
	readTest: (ref: string) => json<TestView>("GET", `/api/me/test/${encodeURIComponent(ref)}`),
	groups: () => json<GroupView[]>("GET", "/api/groups"),
	patchGroup: async (groupId: string, patch: GroupPatch) => void (await call("PATCH", `/api/groups/${encodeURIComponent(groupId)}`, patch)),
	unlinkGroup: async (groupId: string) => void (await call("DELETE", `/api/groups/${encodeURIComponent(groupId)}`)),
};

// What happened, then what to do about it.
const FIELD_TEXT: Record<string, string> = {
	botName: "ニックネームが使えません。1〜14文字で、「LINE」を含まない名前にしてください。",
	webhookKey: "キーが見つかりません。crsr_ で始まるキーを貼り付けてください。",
	museAddress: "Muse のアドレスが見つかりません。@muse.ai で終わるアドレスを貼り付けてください。",
	groupPrompt: "指示が長すぎます。500文字までにしてください。",
	webhookUrl: "この URL は Grok Bot のルーティンのものではありません。ルーティンの Webhook 欄にある POST 先の URL を貼り付けてください。",
};

const CODE_TEXT: Record<string, string> = {
	network: "通信できませんでした。電波の良いところでもう一度お試しください。",
	unauthorized: "ログインの期限が切れました。画面を開き直してください。",
	settings_required: "先にあなたのニックネームを保存してください。",
	not_connected: "先に AI とのつなぎ先を保存してください。",
	not_found: "見つかりませんでした。画面を開き直してください。",
	payload_too_large: "送る内容が大きすぎます。短くしてからもう一度お試しください。",
	invalid_id_token: "LINE でのログインを確かめられませんでした。画面を開き直してください。",
};

export function errorText(error: unknown): string {
	if (!(error instanceof ApiFailure)) return "うまくいきませんでした。もう一度お試しください。";
	if (error.field && FIELD_TEXT[error.field]) return FIELD_TEXT[error.field];
	return CODE_TEXT[error.code] ?? `うまくいきませんでした（${error.code}）。もう一度お試しください。`;
}
