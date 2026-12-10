import { vi } from "vitest";

export function shortTimeouts(): number[] {
	const limits: number[] = [];
	const timeout = AbortSignal.timeout.bind(AbortSignal);
	vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
		limits.push(ms);
		return timeout(1);
	});
	return limits;
}

export function untilAborted(signal: AbortSignal | null | undefined): Promise<never> {
	return new Promise((_resolve, reject) => signal?.addEventListener("abort", () => reject(signal.reason)));
}
