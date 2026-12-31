import { describe, expect, test } from "bun:test";
import { actionOf, isPrintable, splitKeys } from "../src/ui/keys";

describe("splitKeys", () => {
  test("まとめて届いた入力を1キーずつに", () => {
    expect(splitKeys("jjq")).toEqual(["j", "j", "q"]);
    expect(splitKeys("\x1b[Bj\r")).toEqual(["\x1b[B", "j", "\r"]);
    expect(splitKeys("\x1b")).toEqual(["\x1b"]);
    expect(splitKeys("絵😀")).toEqual(["絵", "😀"]);
  });
});

describe("actionOf", () => {
  test("C-j は Enter ではなく下へ（fzf と同じ）", () => {
    expect(actionOf("\n", false)).toBe("down");
    expect(actionOf("\n", true)).toBe("down");
    expect(actionOf("\r", false)).toBe("go");
  });
  test("絞り込み中は、文字のキーを操作に使わない", () => {
    expect(actionOf("s", false)).toBe("stop");
    for (const key of "jksxnRaqg?/+Pw") expect(actionOf(key, true)).toBeUndefined();
    expect([isPrintable("s"), isPrintable("日"), isPrintable("\x1b[5~"), isPrintable("\x01")]).toEqual([true, true, false, false]);
  });
});
