import type { AgentAnswer, AnswerCard, EventStatus, EventWhen, FieldError, Result } from "./types.ts";

/** The card's top line, and the start of its one-line summary. */
export const EVENT_STATUS_LABEL: Record<EventStatus, string> = {
	created: "予定を追加しました",
	updated: "予定を変更しました",
	canceled: "予定を取り消しました",
	invited: "招待を送りました",
};

/** Japan has no daylight saving, so a fixed offset is Japan time all year. */
const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
const WEEKDAYS = "日月火水木金土";
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/i;
const FORMAT_HINT =
	"ISO 8601 で、時刻のある予定は 2026-12-19T19:00:00+09:00、終日の予定は 2026-12-19 の形にしてください（タイムゾーンが無ければ日本時間とみなします）。";

type Point = { allDay: true; day: string } | { allDay: false; at: number };

function isDate(year: number, month: number, day: number): boolean {
	const date = new Date(Date.UTC(year, month - 1, day));
	return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function offsetMinutes(zone: string | undefined): number | null {
	if (zone === undefined) return JST_OFFSET_MS / 60_000;
	if (zone.toUpperCase() === "Z") return 0;
	const [, sign, hours, minutes] = /^([+-])(\d{2}):?(\d{2})$/.exec(zone) ?? [];
	if (Number(hours) > 14 || Number(minutes) > 59) return null;
	return (sign === "-" ? -1 : 1) * (Number(hours) * 60 + Number(minutes));
}

function readPoint(raw: string): Point | null {
	const text = raw.trim();
	const day = DAY.exec(text);
	if (day) return isDate(Number(day[1]), Number(day[2]), Number(day[3])) ? { allDay: true, day: text } : null;
	const time = TIME.exec(text);
	if (!time) return null;
	const [year, month, date, hour, minute, second] = time.slice(1, 7).map((part) => Number(part ?? 0));
	const offset = offsetMinutes(time[7]);
	if (!isDate(year, month, date) || hour > 23 || minute > 59 || second > 59 || offset === null) return null;
	return { allDay: false, at: Date.UTC(year, month - 1, date, hour, minute, second) - offset * 60_000 };
}

function fail(field: "start" | "end", message: string): Result<EventWhen, FieldError> {
	return { ok: false, error: { field, message } };
}

/** The boundary's one reading of the agent's start and end. Each error says how to fix it. */
export function parseWhen(start: string, end: string | undefined): Result<EventWhen, FieldError> {
	const from = readPoint(start);
	if (!from) return fail("start", `「${start}」を日時として読めません。${FORMAT_HINT}日時が分からないときは、card を付けずに text だけで送ってください。`);
	const to = end === undefined ? null : readPoint(end);
	if (end !== undefined && !to) return fail("end", `「${end}」を日時として読めません。${FORMAT_HINT}終わりが分からないときは end を省いてください。`);
	if (to && to.allDay !== from.allDay) {
		return fail("end", "start と同じ形にしてください。終日の予定なら日付だけ（2026-12-20）、時刻のある予定なら日時（2026-12-19T21:00:00+09:00）です。");
	}
	if (from.allDay) {
		const last = to?.allDay ? to.day : undefined;
		if (last !== undefined && last < from.day) return fail("end", "end が start より前です。終日の予定の end は最後の日（その日を含む）にしてください。");
		return { ok: true, value: last === undefined || last === from.day ? { allDay: true, start: from.day } : { allDay: true, start: from.day, end: last } };
	}
	const until = to && !to.allDay ? to.at : undefined;
	if (until !== undefined && until < from.at) return fail("end", "end が start より前です。");
	return { ok: true, value: until === undefined || until === from.at ? { allDay: false, start: from.at } : { allDay: false, start: from.at, end: until } };
}

type Day = { year: number; month: number; date: number; weekday: number };

function dayOf(ymd: string): Day {
	const [year, month, date] = ymd.split("-").map(Number);
	return { year, month, date, weekday: new Date(Date.UTC(year, month - 1, date)).getUTCDay() };
}

function jst(at: number): Day & { time: string } {
	const t = new Date(at + JST_OFFSET_MS);
	return {
		year: t.getUTCFullYear(),
		month: t.getUTCMonth() + 1,
		date: t.getUTCDate(),
		weekday: t.getUTCDay(),
		time: `${t.getUTCHours()}:${String(t.getUTCMinutes()).padStart(2, "0")}`,
	};
}

const sameDay = (a: Day, b: Day) => a.year === b.year && a.month === b.month && a.date === b.date;

/**
 * 「12月19日（金）19:00〜21:00」「12月19日（金）終日」. The start's year shows only when it is
 * not this year in Japan time, so an event booked in the wrong year stands out on the card;
 * the end's only when it is not the start's.
 */
export function formatWhen(when: EventWhen, now: number): string {
	const label = (day: Day, year: number) => `${day.year === year ? "" : `${day.year}年`}${day.month}月${day.date}日（${WEEKDAYS[day.weekday]}）`;
	const thisYear = jst(now).year;
	if (when.allDay) {
		const start = dayOf(when.start);
		return when.end === undefined ? `${label(start, thisYear)}終日` : `${label(start, thisYear)}〜${label(dayOf(when.end), start.year)}終日`;
	}
	const start = jst(when.start);
	const from = `${label(start, thisYear)}${start.time}`;
	if (when.end === undefined) return from;
	const end = jst(when.end);
	return `${from}〜${sameDay(start, end) ? "" : label(end, start.year)}${end.time}`;
}

/** 「予定を追加しました：忘年会 12月19日（金）19:00〜21:00」: the card's altText and its record. */
export function cardSummary(card: AnswerCard, now: number): string {
	return `${EVENT_STATUS_LABEL[card.status]}：${card.title} ${formatWhen(card.when, now)}`;
}

/** What the next prompt reads as this answer: a card's summary comes first, so a clipped excerpt keeps it. */
export function answerDigest(answer: AgentAnswer, now: number): string {
	return answer.card ? `${cardSummary(answer.card, now)} ${answer.text}` : answer.text;
}
