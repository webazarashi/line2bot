import { z } from "zod";
import { parseAgentConnection } from "../agents/adapter.ts";
import { JSON_BODY_MAX, readBody } from "../body.ts";
import { type Config, parseConfig } from "../config.ts";
import { dmChatKey, type LineUserId, parseJobRef, parseLineGroupId } from "../domain/ids.ts";
import { DEFAULT_PERMISSIONS } from "../domain/permissions.ts";
import type { AgentConnection, UserSettings, WakeFailure } from "../domain/types.ts";
import { readRelayCode } from "../email/relay-inbox.ts";
import { relayLocalFor } from "../crypto/seal.ts";
import { createLineApi, type LineApi } from "../line/api.ts";
import { issueMcpToken } from "../mcp/tokens.ts";
import { zAccess, zAgentKind, zBotName, zCalendarAccess } from "../schemas.ts";
import { D1Store } from "../store/d1.ts";
import { type ApiErrorCode, GROUP_PROMPT_MAX, type GroupView, type HandoffView, type MeView } from "./contract.ts";
import { openSession, sessionUser } from "./session.ts";

const STATUS: Record<ApiErrorCode, 400 | 401 | 404 | 413> = {
	invalid_json: 400,
	invalid_body: 400,
	settings_required: 400,
	not_connected: 400,
	invalid_id_token: 401,
	unauthorized: 401,
	not_found: 404,
	payload_too_large: 413,
};

class ApiError extends Error {
	constructor(
		readonly code: ApiErrorCode,
		readonly field?: string,
	) {
		super(code);
	}
}

type Deps = { config: Config; store: D1Store; line: LineApi; db: D1Database; ctx: ExecutionContext };
type Call = { request: Request; me: LineUserId; arg: string; deps: Deps; now: number };
type Route = { method: string; path: RegExp; run: (call: Call) => Promise<Response> };

const sessionBody = z.object({ idToken: z.string().min(1).max(8192) });
const nameBody = z.object({ botName: zBotName });
const permissionsBody = z.object({ permissions: z.object({ calendar: zCalendarAccess, actions: zAccess }) });
const handoffBody = z.object({ kind: zAgentKind });
const groupPatchBody = z
	.object({
		enabled: z.boolean().optional(),
		groupPrompt: z
			.string()
			.max(GROUP_PROMPT_MAX)
			.nullable()
			.optional()
			.transform((s) => (s === undefined ? undefined : s?.trim() || null)),
	})
	.refine((p) => p.enabled !== undefined || p.groupPrompt !== undefined, "enabled or groupPrompt");


async function parseBody<T extends z.ZodType>(request: Request, schema: T): Promise<z.output<T>> {
	const raw = await readBody(request, JSON_BODY_MAX);
	if (!raw) throw new ApiError("payload_too_large");
	let json: unknown;
	try {
		json = JSON.parse(new TextDecoder().decode(raw));
	} catch {
		throw new ApiError("invalid_json");
	}
	const parsed = schema.safeParse(json);
	if (!parsed.success) throw new ApiError("invalid_body", parsed.error.issues[0]?.path.join(".") || undefined);
	return parsed.data;
}

function meView(user: UserSettings | null, conn: AgentConnection | null, failure: WakeFailure | null, config: Config): MeView {
	const view: MeView = {
		botName: user?.botName ?? null,
		permissions: user?.permissions ?? DEFAULT_PERMISSIONS,
		agent: user?.agent ?? null,
		connected: conn !== null,
		mcpUrl: `${config.publicBaseUrl}/mcp`,
	};
	if (user?.relayLocal) view.relayAddress = `${user.relayLocal}@${config.mailDomain}`;
	if (failure) view.wakeFailure = failure;
	return view;
}

async function requireUser({ deps, me }: Call): Promise<UserSettings> {
	const user = await deps.store.getUser(me);
	if (!user) throw new ApiError("settings_required");
	return user;
}

/** The owner's relay address, claiming it the first time anyone asks for it. */
async function relayLocalOf({ deps, me }: Call, user: UserSettings): Promise<string> {
	if (user.relayLocal) return user.relayLocal;
	const relayLocal = await relayLocalFor(deps.config.connectionKek, me);
	await deps.store.setRelayLocal(me, relayLocal);
	return relayLocal;
}

function groupIdOf(arg: string) {
	const groupId = parseLineGroupId(arg);
	if (!groupId) throw new ApiError("not_found");
	return groupId;
}

const noContent = () => new Response(null, { status: 204 });

async function getMe({ deps, me }: Call): Promise<Response> {
	const [user, stored, failure] = await Promise.all([deps.store.getUser(me), deps.store.getConnection(me), deps.store.wakeFailure(me)]);
	return Response.json(meView(user, stored?.conn ?? null, failure, deps.config));
}

/** The row is born here. Permissions keep whatever the owner already chose. */
async function putName(call: Call): Promise<Response> {
	const { request, deps, me, now } = call;
	const body = await parseBody(request, nameBody);
	const [user, stored, failure] = await Promise.all([deps.store.getUser(me), deps.store.getConnection(me), deps.store.wakeFailure(me)]);
	const next: UserSettings = { userId: me, status: "active", agent: null, relayLocal: null, permissions: DEFAULT_PERMISSIONS, ...user, botName: body.botName };
	await deps.store.putUser(next, now);
	return Response.json(meView(next, stored?.conn ?? null, failure, deps.config));
}

/** Its own route: saving the nickname cannot widen what the agent may do. */
async function putPermissions(call: Call): Promise<Response> {
	const { deps, me, now } = call;
	const user = await requireUser(call);
	const { permissions } = await parseBody(call.request, permissionsBody);
	await deps.store.setPermissions(me, permissions, now);
	const [stored, failure] = await Promise.all([deps.store.getConnection(me), deps.store.wakeFailure(me)]);
	return Response.json(meView({ ...user, permissions }, stored?.conn ?? null, failure, deps.config));
}

async function putConnection(call: Call): Promise<Response> {
	const { request, deps, me, now } = call;
	const body = await parseBody(request, z.looseObject({}));
	const user = await requireUser(call);
	const { relayLocal: _ignored, ...fields } = body;
	const relayLocal = fields.kind === "muse" ? await relayLocalOf(call, user) : user.relayLocal;
	const parsed = parseAgentConnection(fields.kind === "muse" ? { ...fields, relayLocal } : fields, deps.config.grokWebhookHosts);
	if (!parsed.ok) throw new ApiError("invalid_body", parsed.error.field);
	await deps.store.putConnection(me, parsed.value, now);
	return Response.json(meView({ ...user, agent: parsed.value.kind, relayLocal }, parsed.value, null, deps.config));
}

/**
 * Unlinking is the owner's own undo, so it answers 204 even when there was nothing left to
 * delete. The nickname and the permissions stay in `users`; everything the agent could use
 * goes (3 節). Group jobs owned here fail at their next wake, because the link is gone.
 */
async function deleteConnection({ deps, me, now }: Call): Promise<Response> {
	await deps.store.unlinkConnection(me, now);
	await deps.ctx.exports.ChatDO.getByName(dmChatKey(me)).forgetOwner(me);
	return noContent();
}

async function postMcpToken(call: Call): Promise<Response> {
	const user = await requireUser(call);
	const { kind } = await parseBody(call.request, handoffBody);
	const view: HandoffView = { token: await issueMcpToken(call.deps.db, call.me, kind, call.now) };
	if (kind === "muse") view.relayAddress = `${await relayLocalOf(call, user)}@${call.deps.config.mailDomain}`;
	return Response.json(view);
}

async function getRelayInbox({ deps, me, now }: Call): Promise<Response> {
	const found = await readRelayCode(deps.db, me, now);
	if (!found) throw new ApiError("not_found");
	return Response.json(found);
}

async function postTest({ deps, me }: Call): Promise<Response> {
	const ref = await deps.ctx.exports.ChatDO.getByName(dmChatKey(me)).createTestJob(me);
	if (!ref) throw new ApiError("not_connected");
	return Response.json({ ref });
}

async function getTest({ deps, me, arg }: Call): Promise<Response> {
	const ref = parseJobRef(arg);
	const view = ref ? await deps.ctx.exports.ChatDO.getByName(dmChatKey(me)).readTestJob(ref, me) : null;
	if (!view) throw new ApiError("not_found");
	return Response.json(view);
}

async function getGroups({ deps, me, now }: Call): Promise<Response> {
	const links = await deps.store.linksOf(me, now);
	const views = await Promise.all(
		links.map(async (link): Promise<GroupView[]> => {
			const member = await deps.line.memberExists(link.groupId, me);
			const summary = member ? await deps.line.groupSummary(link.groupId) : null;
			if (member === false || summary === "gone") {
				await deps.store.deleteLink(link.groupId, me);
				return [];
			}
			return [{ groupId: link.groupId, name: summary?.name ?? null, iconUrl: summary?.pictureUrl ?? null, enabled: link.enabled, groupPrompt: link.groupPrompt }];
		}),
	);
	return Response.json(views.flat());
}

async function patchGroup({ request, deps, me, arg, now }: Call): Promise<Response> {
	const groupId = groupIdOf(arg);
	const patch = await parseBody(request, groupPatchBody);
	if (!(await deps.store.updateLink(groupId, me, patch, now))) throw new ApiError("not_found");
	return noContent();
}

async function deleteGroup({ deps, me, arg }: Call): Promise<Response> {
	if (!(await deps.store.deleteLink(groupIdOf(arg), me))) throw new ApiError("not_found");
	return noContent();
}

const ROUTES: Route[] = [
	{ method: "GET", path: /^\/api\/me$/, run: getMe },
	{ method: "PUT", path: /^\/api\/me\/name$/, run: putName },
	{ method: "PUT", path: /^\/api\/me\/permissions$/, run: putPermissions },
	{ method: "PUT", path: /^\/api\/me\/connection$/, run: putConnection },
	{ method: "DELETE", path: /^\/api\/me\/connection$/, run: deleteConnection },
	{ method: "POST", path: /^\/api\/me\/mcp-token$/, run: postMcpToken },
	{ method: "GET", path: /^\/api\/me\/relay-inbox$/, run: getRelayInbox },
	{ method: "POST", path: /^\/api\/me\/test$/, run: postTest },
	{ method: "GET", path: /^\/api\/me\/test\/([^/]+)$/, run: getTest },
	{ method: "GET", path: /^\/api\/groups$/, run: getGroups },
	{ method: "PATCH", path: /^\/api\/groups\/([^/]+)$/, run: patchGroup },
	{ method: "DELETE", path: /^\/api\/groups\/([^/]+)$/, run: deleteGroup },
];

async function route(request: Request, deps: Deps, now: number): Promise<Response> {
	const { pathname } = new URL(request.url);
	if (request.method === "POST" && pathname === "/api/session") {
		const { idToken } = await parseBody(request, sessionBody);
		const issued = await openSession(deps.line, deps.config.sessionKey, idToken, now);
		if (!issued) throw new ApiError("invalid_id_token");
		return Response.json(issued);
	}
	const me = await sessionUser(request, deps.config.sessionKey, now);
	if (!me) throw new ApiError("unauthorized");
	for (const { method, path, run } of ROUTES) {
		const match = method === request.method ? path.exec(pathname) : null;
		if (match) return run({ request, me, arg: match[1] ?? "", deps, now });
	}
	throw new ApiError("not_found");
}

export async function handleApi(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
	const config = parseConfig(env);
	const deps: Deps = { config, store: new D1Store(env.DB, config), line: createLineApi(config), db: env.DB, ctx };
	try {
		return await route(request, deps, Date.now());
	} catch (error) {
		if (!(error instanceof ApiError)) throw error;
		return Response.json(error.field ? { error: error.code, field: error.field } : { error: error.code }, { status: STATUS[error.code] });
	}
}
