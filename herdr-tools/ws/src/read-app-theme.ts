import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { AppTheme } from "@herdr-tools/tmux";

/** Herdr app の src/settings.rs にある既定のテーマ。working・blocked は、既定のテーマだけが自分の色を持つ */
interface Palette {
  background: string;
  ansi1: string;
  ansi2: string;
  ansi4: string;
  working: string;
  blocked: string;
}
const STATUS = { working: "#e5c07b", blocked: "#f0705f" };
const GRAPHITE: Palette = { background: "#17191d", ansi1: "#dc8c95", ansi2: "#a6bd91", ansi4: "#96b2d7", ...STATUS };
const PRESETS: Record<string, Palette> = {
  graphite: GRAPHITE,
  ink: { background: "#111720", ansi1: "#e58c9a", ansi2: "#89c5aa", ansi4: "#91b6ee", ...STATUS },
  moss: { background: "#151c19", ansi1: "#df978d", ansi2: "#a0c4a2", ansi4: "#99b9cd", ...STATUS },
};
const FOREGROUND = "#eeeeef";

const channels = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const mix = (a: string, b: string, t: number) => `#${channels(a).map((x, i) => Math.round(x * (1 - t) + channels(b)[i]! * t).toString(16).padStart(2, "0")).join("")}`;
const isLight = (hex: string) => {
  const [r, g, b] = channels(hex);
  return (0.2126 * r! + 0.7152 * g! + 0.0722 * b!) / 255 > 0.5;
};
const isHex = (v: unknown, digits = /^#[0-9a-f]{6}$/i): v is string => typeof v === "string" && digits.test(v);

function readJson(path: string): Record<string, any> | undefined {
  try {
    const value = JSON.parse(readFileSync(path, "utf8"));
    return value && typeof value === "object" ? value : undefined;
  } catch {
    return undefined;
  }
}

function themeFile(dir: string, name: string): { palette: Palette; colors: Record<string, unknown> } | undefined {
  const file = readJson(join(dir, "themes", `${name}.json`));
  const [background, ansi1, ansi2, ansi3, ansi4] = [file?.background, ...[1, 2, 3, 4].map((i) => file?.ansi?.[i])];
  if (!isHex(background) || !isHex(ansi1) || !isHex(ansi2) || !isHex(ansi3) || !isHex(ansi4)) return undefined;
  return { palette: { background, ansi1, ansi2, ansi4, working: ansi3, blocked: ansi1 }, colors: file?.colors ?? {} };
}

function appDir() {
  return process.env.HERDR_APP_HOME || join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "herdr-app");
}

/**
 * Herdr app の settings.json が選んでいるテーマの色。アプリと同じ決め方（背景と文字から灰色を作り、colors で上書きする）で求める。
 * 端末の背景は暗いので、明暗の組なら暗いほうを使い、明るいテーマなら既定の graphite にする。設定が無い・読めないときも graphite。
 * レイアウトの theme・colors は、一覧をどのレイアウトで見ているか分からないので見ない
 */
export function readAppTheme(dir = appDir()): AppTheme {
  const settings = readJson(join(dir, "settings.json"));
  const chosen = settings?.theme;
  const name = typeof chosen === "string" ? chosen : typeof chosen?.dark === "string" ? chosen.dark : "graphite";
  const found = PRESETS[name] ? { palette: PRESETS[name], colors: {} } : themeFile(dir, name);
  const theme = found && !isLight(found.palette.background) ? found : { palette: GRAPHITE, colors: {} };
  const { background, ansi1, ansi2, ansi4, working, blocked } = theme.palette;
  const tokens: AppTheme = {
    background,
    foreground: FOREGROUND,
    muted: mix(background, FOREGROUND, 0.6),
    dim: mix(background, FOREGROUND, 0.38),
    idle: mix(background, FOREGROUND, 0.38),
    unknown: mix(background, FOREGROUND, 0.38),
    border: "#ffffff18",
    selected: "#ffffff17",
    accent: ansi4,
    ansi1,
    ansi2,
    working,
    blocked,
  };
  for (const colors of [theme.colors, settings?.colors ?? {}] as Record<string, unknown>[])
    for (const key of Object.keys(tokens) as (keyof AppTheme)[]) if (isHex(colors[key], /^#([0-9a-f]{6}|[0-9a-f]{8})$/i)) tokens[key] = colors[key];
  return tokens;
}
