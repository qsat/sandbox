import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readAppTheme } from "../src/read-app-theme";

function app(settings?: unknown, themes: Record<string, unknown> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "app-"));
  mkdirSync(join(dir, "themes"));
  if (settings !== undefined) writeFileSync(join(dir, "settings.json"), typeof settings === "string" ? settings : JSON.stringify(settings));
  for (const [name, theme] of Object.entries(themes)) writeFileSync(join(dir, "themes", `${name}.json`), JSON.stringify(theme));
  return readAppTheme(dir);
}
const ansi = ["#000000", "#e06c75", "#98c379", "#e5c07b", "#61afef"];
const GRAPHITE = { background: "#17191d", accent: "#96b2d7", blocked: "#f0705f", working: "#e5c07b", muted: "#98999b", dim: "#696a6d" };

test("設定が無い・壊れている・明るいテーマなら graphite", () => {
  expect(app()).toMatchObject(GRAPHITE);
  expect(app("{")).toMatchObject(GRAPHITE);
  expect(app({ theme: "paper" })).toMatchObject(GRAPHITE);
  expect(app({ theme: "white" }, { white: { background: "#ffffff", ansi, colors: { blocked: "#ff0000" } } })).toMatchObject(GRAPHITE);
});
test("明暗の組なら暗いほう", () => expect(app({ theme: { light: "paper", dark: "ink" } }).background).toBe("#111720"));
test("テーマのファイルは ansi から状態の色を取り、テーマの colors、設定の colors の順に上書きする", () => {
  const theme = app({ theme: "one", colors: { dim: "#123456", muted: "bad" } }, { one: { background: "#21252b", ansi, colors: { dim: "#ffffff", blocked: "#ff0000" } } });
  expect(theme).toMatchObject({ background: "#21252b", ansi1: "#e06c75", accent: "#61afef", working: "#e5c07b", blocked: "#ff0000", dim: "#123456" });
  expect(theme.muted).toMatch(/^#[0-9a-f]{6}$/);
});
