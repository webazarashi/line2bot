export type Mentionee = { index: number; length: number; isSelf: boolean };

export function stripSelfMentions(text: string, mentionees: Mentionee[]): { mentioned: boolean; text: string } {
	const own = mentionees.filter((m) => m.isSelf).sort((a, b) => b.index - a.index);
	let out = text;
	for (const m of own) out = out.slice(0, m.index) + out.slice(m.index + m.length);
	return { mentioned: own.length > 0, text: out.trim() };
}
