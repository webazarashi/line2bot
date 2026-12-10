import { parseConfig } from "../config.ts";
import type { LineUserId } from "../domain/ids.ts";
import { D1Store } from "../store/d1.ts";
import { ownerOfMcpToken } from "./tokens.ts";

export async function authenticate(request: Request, env: Env): Promise<LineUserId | null> {
	const token = /^Bearer\s+(\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
	if (!token) return null;
	const userId = await ownerOfMcpToken(env.DB, token);
	if (!userId) return null;
	const user = await new D1Store(env.DB, parseConfig(env)).getUser(userId);
	return user?.status === "active" ? userId : null;
}
