import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

/** ws が起動・再開する claude に毎回渡す引数を、設定ファイル（config.json の claudeArgs）から読む。ファイルか claudeArgs が無ければ空 */
export async function readDefaultClaudeArgs(env: Record<string, string | undefined>) {
  const path = join(env.XDG_CONFIG_HOME || join(env.HOME || homedir(), ".config"), "herdr-tools", "config.json");
  const text = await readFile(path, "utf8").catch((e: NodeJS.ErrnoException) => {
    if (e.code === "ENOENT") return undefined;
    throw e;
  });
  if (text === undefined) return [];
  const claudeArgs: unknown = parseConfig(path, text).claudeArgs ?? [];
  if (!Array.isArray(claudeArgs) || !claudeArgs.every((a) => typeof a === "string")) {
    throw new Error(`${path} の claudeArgs は文字列の配列で書いてください（例: ["--permission-mode", "bypassPermissions"]）`);
  }
  return claudeArgs;
}

function parseConfig(path: string, text: string) {
  try {
    const config: unknown = JSON.parse(text);
    if (typeof config === "object" && config !== null && !Array.isArray(config)) return config as { claudeArgs?: unknown };
  } catch {
    // 下の throw で、ファイルの場所を添えて知らせる
  }
  throw new Error(`${path} を JSON のオブジェクトとして読めません`);
}
