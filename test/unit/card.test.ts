import { describe, expect, it } from "vitest";
import { answerDigest, cardSummary, formatWhen, parseWhen } from "../../src/domain/card.ts";
import type { EventCard, EventWhen } from "../../src/domain/types.ts";

/** 2026-12-14 12:00 in Japan. */
const NOW = Date.UTC(2026, 11, 14, 3, 0);

function when(start: string, end?: string): EventWhen {
	const parsed = parseWhen(start, end);
	if (!parsed.ok) throw new Error(`${parsed.error.field}: ${parsed.error.message}`);
	return parsed.value;
}

const shown = (start: string, end?: string) => formatWhen(when(start, end), NOW);

function failure(start: string, end?: string) {
	const parsed = parseWhen(start, end);
	if (parsed.ok) throw new Error(`read ${start} ${end ?? ""} as ${JSON.stringify(parsed.value)}`);
	return parsed.error;
}

describe("event times", () => {
	it("writes a timed event in Japan time with its weekday, and the end alone when it is the same day", () => {
		expect(shown("2026-12-19T19:00:00+09:00", "2026-12-19T21:00:00+09:00")).toBe("12月19日（土）19:00〜21:00");
		expect(shown("2026-12-19T09:05:00+09:00")).toBe("12月19日（土）9:05");
	});

	it("reads a time without a zone as Japan time", () => {
		expect(when("2026-12-19T19:00")).toEqual(when("2026-12-19T19:00:00+09:00"));
	});

	it("moves a UTC or foreign time onto the Japanese calendar, across the date line", () => {
		expect(shown("2026-12-19T15:30:00Z")).toBe("12月20日（日）0:30");
		expect(shown("2026-12-19T05:00:00-05:00")).toBe("12月19日（土）19:00");
	});

	it("names both days when a timed event ends on another day", () => {
		expect(shown("2026-12-19T23:00:00+09:00", "2026-12-20T01:00:00+09:00")).toBe("12月19日（土）23:00〜12月20日（日）1:00");
	});

	it("says 終日 for an all-day event, single or across days, the end being the last day", () => {
		expect(shown("2026-12-19")).toBe("12月19日（土）終日");
		expect(shown("2026-12-19", "2026-12-19")).toBe("12月19日（土）終日");
		expect(shown("2026-12-19", "2026-12-21")).toBe("12月19日（土）〜12月21日（月）終日");
	});

	it("shows the year only when it is not this year in Japan, and on the end only when it is not the start's", () => {
		expect(shown("2027-01-08")).toBe("2027年1月8日（金）終日");
		expect(shown("2027-01-08", "2027-01-10")).toBe("2027年1月8日（金）〜1月10日（日）終日");
		expect(shown("2026-12-31", "2027-01-01")).toBe("12月31日（木）〜2027年1月1日（金）終日");
		expect(shown("2026-12-31T23:00:00+09:00", "2027-01-01T01:00:00+09:00")).toBe("12月31日（木）23:00〜2027年1月1日（金）1:00");
		expect(formatWhen(when("2027-01-08"), Date.UTC(2027, 0, 2))).toBe("1月8日（金）終日");
		// 2026-12-31 20:00 UTC is already New Year's Day in Japan.
		expect(formatWhen(when("2027-01-08"), Date.UTC(2026, 11, 31, 20))).toBe("1月8日（金）終日");
	});

	it("refuses a start it cannot read and says which shapes it takes", () => {
		for (const bad of ["12月19日 19時", "2026-02-30", "2026-12-19T25:00", "2026-12-19T19:00+15:00", "tomorrow"]) {
			const error = failure(bad);
			expect(error.field, bad).toBe("start");
			expect(error.message).toContain("2026-12-19T19:00:00+09:00");
			expect(error.message).toContain("card を付けずに text だけで");
		}
	});

	it("refuses an end that is unreadable, of the other shape, or before the start", () => {
		expect(failure("2026-12-19T19:00", "夜").field).toBe("end");
		expect(failure("2026-12-19", "2026-12-19T21:00").message).toContain("start と同じ形");
		expect(failure("2026-12-19T19:00", "2026-12-19T18:00").message).toContain("end が start より前");
		expect(failure("2026-12-19", "2026-12-18").field).toBe("end");
	});
});

describe("card summary", () => {
	const card = (status: EventCard["status"]): EventCard => ({ type: "event", status, title: "忘年会", when: when("2026-12-19T19:00", "2026-12-19T21:00") });

	it("starts with what was done to the event, for each of the four", () => {
		expect(cardSummary(card("created"), NOW)).toBe("予定を追加しました：忘年会 12月19日（土）19:00〜21:00");
		expect(cardSummary(card("updated"), NOW)).toBe("予定を変更しました：忘年会 12月19日（土）19:00〜21:00");
		expect(cardSummary(card("canceled"), NOW)).toBe("予定を取り消しました：忘年会 12月19日（土）19:00〜21:00");
		expect(cardSummary(card("invited"), NOW)).toBe("招待を送りました：忘年会 12月19日（土）19:00〜21:00");
	});

	it("records a card answer by its summary first, and a text answer as written", () => {
		expect(answerDigest({ text: "当日はリマインドします", buttons: [], card: card("created") }, NOW)).toBe(
			"予定を追加しました：忘年会 12月19日（土）19:00〜21:00 当日はリマインドします",
		);
		expect(answerDigest({ text: "**了解**です", buttons: [] }, NOW)).toBe("**了解**です");
	});
});
