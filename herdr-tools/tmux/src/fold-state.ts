import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** ws ui で畳んだ workspace のパス。ファイルが無い・読めない・形が違うときは、何も畳んでいないとみなす */
export function readFolded(file: string): ReadonlySet<string> {
  try {
    const v = JSON.parse(readFileSync(file, "utf8"));
    return new Set(Array.isArray(v) ? v.filter((x) => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}

/** 開いているほかの画面（サイドバーと popup）が畳んだものを消さないよう、読み直してから切り替える */
export function toggleFolded(file: string, workspacePath: string): ReadonlySet<string> {
  const before = readFolded(file);
  const after = new Set(before.has(workspacePath) ? [...before].filter((p) => p !== workspacePath) : [...before, workspacePath]);
  mkdirSync(dirname(file), { recursive: true });
  const writing = `${file}.${process.pid}`;
  writeFileSync(writing, JSON.stringify([...after]) + "\n");
  renameSync(writing, file);
  return after;
}
