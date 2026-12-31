import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFolded, toggleFolded } from "../src/fold-state";

const newFile = () => join(mkdtempSync(join(tmpdir(), "fold-state-")), "herdr-tools", "ui-folded.json");

describe("畳んだリポジトリの保存", () => {
  test("畳むと残り、もう一度切り替えると消える。ほかのリポジトリには触れない", () => {
    const file = newFile();
    toggleFolded(file, "/g/a");
    toggleFolded(file, "/g/b");
    expect([...readFolded(file)]).toEqual(["/g/a", "/g/b"]);
    toggleFolded(file, "/g/a");
    expect([...readFolded(file)]).toEqual(["/g/b"]);
  });
  test("ファイルが無ければ、何も畳んでいない", () => expect(readFolded(newFile()).size).toBe(0));
  test.each(["", "{", "{}", "null"])("壊れたファイル（%p）なら、何も畳んでいない", (content) => {
    const file = join(mkdtempSync(join(tmpdir(), "fold-state-")), "ui-folded.json");
    writeFileSync(file, content);
    expect(readFolded(file).size).toBe(0);
  });
});
