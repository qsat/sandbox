import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** ほかのプロセスが書きかけを読まないよう、別の名前で書いてから置き換える */
export function writeStateFile(file: string, value: unknown) {
  mkdirSync(dirname(file), { recursive: true });
  const writing = `${file}.${process.pid}`;
  writeFileSync(writing, JSON.stringify(value) + "\n");
  renameSync(writing, file);
}
