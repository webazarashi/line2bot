import { parseConfig } from "./config.ts";
import { D1Store } from "./store/d1.ts";

export async function runCron(env: Env, now: number): Promise<void> {
	await new D1Store(env.DB, parseConfig(env)).purgeExpired(now);
}
