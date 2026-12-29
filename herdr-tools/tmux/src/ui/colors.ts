import { BOARD_COLORS } from "@herdr-tools/utils/board-colors";

/** 一覧に使う、アプリのテーマの色（#rrggbb か #rrggbbaa）。名前はアプリの theme() と同じ */
export type AppTheme = Record<"background" | "foreground" | "muted" | "dim" | "accent" | "border" | "selected" | "blocked" | "working" | "idle" | "unknown" | "ansi1", string>;

export type Paint = (s: string) => string;

const RESET = "\x1b[0m";

/** 端末は半透明の色を出せないので、背景に重ねた色にする */
function over(color: string, background: string, opacity = 1) {
  const at = (hex: string, i: number) => parseInt(hex.slice(i, i + 2), 16);
  const alpha = (color.length === 9 ? at(color, 7) / 255 : 1) * opacity;
  return [1, 3, 5].map((i) => Math.round(at(color, i) * alpha + at(background, i) * (1 - alpha))).join(";");
}

export function boardColors(t: AppTheme) {
  const code = (color: string, opacity?: number) => `38;2;${over(color, t.background, opacity)}`;
  const paint = (...codes: string[]): Paint => (s) => (s ? `\x1b[${codes.join(";")}m${s}${RESET}` : "");
  const bg = (color: string) => `\x1b[48;2;${over(color, t.background)}m`;
  const status: Record<string, Paint> = {
    blocked: paint("1", code(t.blocked)),
    error: paint("1", code(t.ansi1)),
    done: paint(code(BOARD_COLORS.done)),
    working: paint(code(t.working)),
    idle: paint(code(t.idle)),
  };
  return {
    text: paint(code(t.foreground)),
    strong: paint("1", code(t.foreground)),
    muted: paint(code(t.muted)),
    dim: paint(code(t.dim)),
    accent: paint(code(t.accent)),
    danger: paint(code(t.ansi1)),
    rule: paint(code(t.border)),
    matched: paint("1", "4", code(t.working)),
    repository: paint("1", code(BOARD_COLORS.repository)),
    branch: paint(code(BOARD_COLORS.branch)),
    mainBranch: paint("1", code(BOARD_COLORS.branch)),
    /** 利用上限と context の割合 */
    tone: { muted: paint(code(t.accent)), strong: paint(code(t.blocked)), danger: paint(code(t.ansi1)) },
    status: (s: string) => status[s] ?? paint(code(t.unknown)),
    /** 状態の印。done だけは文字より薄い */
    mark: (s: string) => (s === "done" ? paint(code(BOARD_COLORS.done, BOARD_COLORS.doneOpacity)) : (status[s] ?? paint(code(t.unknown)))),
    bg: {
      selected: bg(BOARD_COLORS.selectedBg),
      selectedUnfocused: bg(t.selected),
      current: bg(BOARD_COLORS.currentPaneBg),
      repository: bg(BOARD_COLORS.repositoryHeaderBg),
      confirm: bg(`${t.blocked.slice(0, 7)}40`),
      /** 行の中で選んでいるエージェント */
      stop: bg("#ffffff59"),
    },
  };
}

export type BoardPaints = ReturnType<typeof boardColors>;
