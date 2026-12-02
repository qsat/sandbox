import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readDefaultClaudeArgs } from "../src/read-default-claude-args";

describe("readDefaultClaudeArgs", () => {
  let configHome = "";
  beforeEach(() => {
    configHome = mkdtempSync(join(tmpdir(), "ws-config-"));
  });
  afterEach(() => rmSync(configHome, { recursive: true, force: true }));

  const writeConfig = (text: string) => {
    mkdirSync(join(configHome, "herdr-tools"), { recursive: true });
    writeFileSync(join(configHome, "herdr-tools", "config.json"), text);
  };
  const read = () => readDefaultClaudeArgs({ XDG_CONFIG_HOME: configHome });

  test("設定ファイルが無ければ空", async () => {
    expect(await read()).toEqual([]);
  });

  test("claudeArgs が無ければ空", async () => {
    writeConfig("{}");
    expect(await read()).toEqual([]);
  });

  test("claudeArgs の配列をそのまま返す", async () => {
    writeConfig('{ "claudeArgs": ["--permission-mode", "bypassPermissions"] }');
    expect(await read()).toEqual(["--permission-mode", "bypassPermissions"]);
  });

  test("XDG_CONFIG_HOME が無ければ HOME の .config の下を読む", async () => {
    mkdirSync(join(configHome, ".config", "herdr-tools"), { recursive: true });
    writeFileSync(join(configHome, ".config", "herdr-tools", "config.json"), '{ "claudeArgs": ["--model", "x"] }');
    expect(await readDefaultClaudeArgs({ HOME: configHome })).toEqual(["--model", "x"]);
  });

  test.each([
    ["文字列 1 つ", '{ "claudeArgs": "--permission-mode bypassPermissions" }', "claudeArgs は文字列の配列で"],
    ["文字列でない要素", '{ "claudeArgs": ["--max-turns", 3] }', "claudeArgs は文字列の配列で"],
    ["JSON として壊れている", "{ claudeArgs: ", "JSON のオブジェクトとして読めません"],
    ["オブジェクトでない", '["--permission-mode"]', "JSON のオブジェクトとして読めません"],
  ])("書き方の誤り（%s）は、既定の引数なしで起動せずに断る", async (_name, text, message) => {
    writeConfig(text);
    await expect(read()).rejects.toThrow(message);
  });
});
