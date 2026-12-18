import { afterEach, describe, expect, it, vi } from "vitest";
import { parseMuseRelay } from "../../src/agents/muse-relay.ts";

const env = { MUSE_RELAY_URL: "https://relay.test/hook", MUSE_RELAY_TOKEN: "relay-token", MUSE_RELAY_OWNER: `U${"0".repeat(32)}` };

afterEach(() => {
	vi.restoreAllMocks();
});

describe("muse relay settings", () => {
	it("is off, silently, when nothing is set", () => {
		const log = vi.spyOn(console, "error");
		expect(parseMuseRelay({ LINE_CHANNEL_SECRET: "x" })).toBeNull();
		expect(log).not.toHaveBeenCalled();
	});

	it("reads the three settings", () => {
		expect(parseMuseRelay(env)).toEqual({ url: env.MUSE_RELAY_URL, token: env.MUSE_RELAY_TOKEN, owner: env.MUSE_RELAY_OWNER });
	});

	// A throw here would take the bot down for every owner, and the log must not hold the token.
	it.each([
		["MUSE_RELAY_URL", { ...env, MUSE_RELAY_URL: "http://relay.test/hook" }],
		["MUSE_RELAY_OWNER", { ...env, MUSE_RELAY_OWNER: "taro" }],
		["MUSE_RELAY_TOKEN", { MUSE_RELAY_URL: env.MUSE_RELAY_URL, MUSE_RELAY_OWNER: env.MUSE_RELAY_OWNER }],
	])("is off and names %s when it is missing or malformed", (name, broken) => {
		const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
		expect(parseMuseRelay(broken)).toBeNull();
		expect(log.mock.calls).toEqual([["muse relay is off, check", name]]);
	});
});
