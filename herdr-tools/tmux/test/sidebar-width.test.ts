import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readSidebarWidth } from "../src/sidebar-width";

const newFile = () => join(mkdtempSync(join(tmpdir(), "sidebar-width-")), "sidebar-width.json");

describe("保存したサイドバーの幅", () => {
  test("ファイルが無ければ既定の幅", () => expect(readSidebarWidth(newFile())).toBe(28));
  test.each([
    ["保存した幅を使う", "58", 58],
    ["狭すぎる幅は、下限まで広げる", "3", 20],
    ["壊れていれば既定の幅", "{", 28],
    ["数でなければ既定の幅", '"58"', 28],
  ])("%s", (_, content, expected) => {
    const file = newFile();
    writeFileSync(file, content);
    expect(readSidebarWidth(file)).toBe(expected);
  });
});
