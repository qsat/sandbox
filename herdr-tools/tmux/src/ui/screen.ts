import { ICON } from "./icons";

const ANSI = /\x1b\[[0-9;:?]*[A-Za-z]/g;
const ANSI_OR_CHAR = /\x1b\[[0-9;:?]*[A-Za-z]|[\s\S]/gu;
const RESET = "\x1b[0m";

export function visibleWidth(s: string) {
  return Bun.stringWidth(s.replace(ANSI, ""));
}

export function fitToWidth(s: string, width: number) {
  let used = 0;
  let out = "";
  let styled = false;
  for (const [token] of s.matchAll(ANSI_OR_CHAR)) {
    if (token.startsWith("\x1b[")) {
      out += token;
      styled = token !== RESET;
      continue;
    }
    const w = Bun.stringWidth(token);
    if (used + w > width) return styled ? out + RESET : out;
    used += w;
    out += token;
  }
  return out;
}

/** 幅に収まらなければ、末尾を省略の印にして切ったと分かるようにする */
export function truncate(s: string, width: number) {
  if (visibleWidth(s) <= width) return s;
  return width <= 0 ? "" : fitToWidth(s, width - 1) + ICON.ellipsis;
}

/** 幅ちょうどにする（足りなければ空白で埋め、長ければ切る） */
export function pad(s: string, width: number) {
  const fitted = truncate(s, width);
  return fitted + " ".repeat(Math.max(0, width - visibleWidth(fitted)));
}

/** 左と右に寄せて 1 行にする。狭いときは左を切り、右は残す */
export function spread(left: string, right: string, width: number) {
  if (!right) return pad(left, width);
  const room = width - visibleWidth(right) - 1;
  return room < 1 ? pad(left, width) : `${pad(left, room)} ${right}`;
}

/** 行に背景を敷く。行の中で色を戻した後にも敷き直す */
export function withBackground(s: string, bg: string) {
  return bg + s.replaceAll(RESET, RESET + bg) + RESET;
}

/** 幅で折り返す。maxLines を超えた分は省略の印で切る */
export function wrap(s: string, width: number, maxLines: number) {
  const lines: string[] = [];
  let rest = s;
  while (rest && lines.length < maxLines) {
    const line = lines.length === maxLines - 1 ? truncate(rest, width) : fitToWidth(rest, width);
    if (!line) break;
    lines.push(line);
    rest = line.endsWith(ICON.ellipsis) ? "" : rest.slice(line.length).trimStart();
  }
  return lines;
}

/** capture-pane の出力から、色以外の制御（リンク・文字集合の切り替え）と末尾の空行を除く */
export function capturedLines(text: string) {
  const lines = text
    .replace(/\x1b\][\s\S]*?(?:\x07|\x1b\\)/g, "")
    .replace(/[\x0e\x0f\r]/g, "")
    .replace(/\t/g, " ")
    .split("\n");
  while (lines.length && !lines.at(-1)!.replace(ANSI, "").trim()) lines.pop();
  return lines;
}
