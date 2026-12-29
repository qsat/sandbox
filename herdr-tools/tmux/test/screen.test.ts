import { describe, expect, test } from "bun:test";
import { ICON } from "../src/ui/icons";
import { capturedLines, fitToWidth, pad, spread, truncate, visibleWidth, withBackground, wrap } from "../src/ui/screen";

describe("fitToWidth", () => {
  test("表示幅で切る（全角は 2 桁）", () => {
    expect(fitToWidth("abc", 2)).toBe("ab");
    expect(fitToWidth("日本語", 5)).toBe("日本");
    expect(fitToWidth("abc", 5)).toBe("abc");
  });
  test("色の指定は幅に数えず、切ったときは色を戻す", () => {
    expect(fitToWidth("\x1b[1mabc\x1b[0m", 2)).toBe("\x1b[1mab\x1b[0m");
    expect(fitToWidth("\x1b[1mab\x1b[0m", 2)).toBe("\x1b[1mab\x1b[0m");
  });
});

describe("幅をそろえる", () => {
  test("truncate は切ったところに省略の印を出し、幅を超えない", () => {
    expect(truncate("abcdef", 4)).toBe(`abc${ICON.ellipsis}`);
    expect(truncate("日本語です", 6)).toBe(`日本${ICON.ellipsis}`);
    expect(truncate("abc", 3)).toBe("abc");
  });
  test("pad はいつも幅ちょうどになる（全角の途中で切れても）", () => {
    for (const w of [1, 2, 3, 6, 7, 20]) expect(visibleWidth(pad("\x1b[1m日本語です\x1b[0m", w))).toBe(w);
  });
  test("spread は狭いとき左を切り、右を残す", () => {
    expect(spread("abcdef", "3m", 7)).toBe(`abc${ICON.ellipsis} 3m`);
    expect(spread("ab", "3m", 7)).toBe("ab   3m");
  });
  test("wrap は折り返し、行数を超えたら省略の印で切る", () => {
    expect(wrap("abcdefgh", 3, 2)).toEqual(["abc", `de${ICON.ellipsis}`]);
    expect(wrap("abcd", 3, 2)).toEqual(["abc", "d"]);
  });
});

test("withBackground は、行の中で色を戻した後にも背景を敷き直す", () => {
  const BG = "\x1b[48;2;1;2;3m";
  expect(withBackground("\x1b[1ma\x1b[0mb", BG)).toBe(`${BG}\x1b[1ma\x1b[0m${BG}b\x1b[0m`);
});

test("capturedLines は、色を残してリンクと末尾の空行を除く", () => {
  expect(capturedLines("\x1b[1ma\x1b[0m \x1b]8;;https://example.com\x1b\\link\x1b]8;;\x1b\\\n\nb\n\x1b[0m  \n\n")).toEqual(["\x1b[1ma\x1b[0m link", "", "b"]);
});
