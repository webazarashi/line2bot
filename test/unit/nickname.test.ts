import { describe, expect, it } from "vitest";
import { nicknameError } from "../../app/texts.ts";

const LINE_ERROR = "「LINE」を含む名前は使えません。LINE が自社サービスと紛らわしい名前を禁じているためです。";

describe("the line under the nickname field", () => {
	it("calls out LINE the moment it is typed, in any width or case", () => {
		for (const name of ["LINE", "myLine", "line太郎", "ＬＩＮＥ公式", "ｌｉｎｅ"]) {
			expect(nicknameError(name, false), name).toBe(LINE_ERROR);
			expect(nicknameError(name, true), name).toBe(LINE_ERROR);
		}
	});

	it("stays empty for a name the server takes, and for an empty field nobody has left yet", () => {
		for (const name of ["たくや", "LIN E", "ライン"]) {
			expect(nicknameError(name, false), name).toBeNull();
			expect(nicknameError(name, true), name).toBeNull();
		}
		expect(nicknameError("", false)).toBeNull();
	});

	it("names the other problems once the owner leaves the field or presses next", () => {
		expect(nicknameError("", true)).toBe("ニックネームを入力してください。");
		expect(nicknameError("あ".repeat(12), true)).toBe("11文字以内にしてください（いま12文字）。");
		expect(nicknameError("たく​や", true)).toBe("使えない文字が含まれています。");
	});
});
