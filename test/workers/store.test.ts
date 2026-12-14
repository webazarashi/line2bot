import { describe, expect, it } from "vitest";
import { GROUP_LINK_TTL_MS } from "../../src/domain/retention.ts";
import { GROUP_LINK_CAP } from "../../src/store/d1.ts";
import { botName, config, freshDb, groupId, user, userId } from "./helpers.ts";

const NOW = 1_700_000_000_000;

describe("D1Store", () => {
	it("reads the typed config from the test bindings", () => {
		expect(config.retentionMode).toBe("strict");
		expect(config.lineApiBase).toBe("https://fake-line.test");
		expect(config.appUrl).toBe("https://line2bot.test/app/");
	});

	it("round-trips user settings", async () => {
		const store = await freshDb();
		const a = user(userId(1), "たくや");
		await store.putUser(a, NOW);
		expect(await store.getUser(a.userId)).toEqual(a);
		await store.setUserStatus(a.userId, "blocked", NOW);
		expect((await store.getUser(a.userId))?.status).toBe("blocked");
		expect(await store.getUser(userId(999))).toBeNull();
	});

	it("changes the follow status only through follow and unfollow, never through a settings save", async () => {
		const store = await freshDb();
		const a = user(userId(3), "たくや");
		await store.putUser(a, NOW);
		await store.setUserStatus(a.userId, "blocked", NOW + 1);
		await store.putUser({ ...a, botName: botName("たくや2") }, NOW + 2);
		expect(await store.getUser(a.userId)).toMatchObject({ botName: "たくや2", status: "blocked" });

		const early = userId(4);
		await store.setUserStatus(early, "blocked", NOW);
		expect(await store.getUser(early)).toBeNull();
		await store.putUser(user(early, "あとから"), NOW + 1);
		expect((await store.getUser(early))?.status).toBe("blocked");
		await store.setUserStatus(early, "active", NOW + 2);
		expect((await store.getUser(early))?.status).toBe("active");
	});

	it("caps 13 concurrent registrations at 12 links and still refreshes an existing member", async () => {
		const store = await freshDb();
		const g = groupId(77);
		const members = Array.from({ length: 13 }, (_, i) => user(userId(100 + i), `m${i}`));
		const veteran = user(userId(500), "古参");
		for (const m of [...members, veteran]) await store.putUser(m, NOW);

		await store.registerLink(g, veteran.userId, NOW);
		const results = await Promise.all(members.map((m) => store.registerLink(g, m.userId, NOW + 1)));
		expect(results.filter((r) => r === "registered")).toHaveLength(GROUP_LINK_CAP - 1);
		expect(results.filter((r) => r === "capped")).toHaveLength(2);
		expect(await store.activeLinks(g, NOW + 1)).toHaveLength(GROUP_LINK_CAP);

		const later = NOW + 60_000;
		expect(await store.registerLink(g, veteran.userId, later)).toBe("refreshed");
		const link = await store.getLink(g, veteran.userId, later);
		expect(link?.observedAt).toBe(later);
		expect(link?.expiresAt).toBe(later + GROUP_LINK_TTL_MS);
	});

	it("drops links from the candidates once they pass the 23h strict expiry", async () => {
		const store = await freshDb();
		const g = groupId(78);
		const a = user(userId(6), "A");
		await store.putUser(a, NOW);
		await store.registerLink(g, a.userId, NOW);
		expect(await store.activeLinks(g, NOW + GROUP_LINK_TTL_MS - 1)).toEqual([{ userId: a.userId, botName: a.botName, agent: "grok" }]);
		expect(await store.activeLinks(g, NOW + GROUP_LINK_TTL_MS)).toEqual([]);
		await store.purgeExpired(NOW + GROUP_LINK_TTL_MS);
		expect(await store.getLink(g, a.userId, 0)).toBeNull();
	});

	it("leaves blocked and unconnected users out of the candidates", async () => {
		const store = await freshDb();
		const g = groupId(79);
		const blocked = user(userId(5), "A");
		const unconnected = user(userId(2), "B", null);
		for (const u of [blocked, unconnected]) {
			await store.putUser(u, NOW);
			await store.registerLink(g, u.userId, NOW);
		}
		await store.setUserStatus(blocked.userId, "blocked", NOW);
		expect(await store.activeLinks(g, NOW)).toEqual([]);
	});
});
