import { contextUsage } from "@herdr-tools/utils/context-usage";
import { usageSegments } from "@herdr-tools/utils/usage-segments";
import { worktreeDisplayName } from "@herdr-tools/utils/worktree-display-name";
import type { AgentNode, ClaudeUsage } from "@herdr-tools/ws-core";
import { agentTitle, filterWords, isSelectable, isWaiting, scrollTo, type BoardRow, type countByStatus } from "./board";
import { commandIcon, ICON, statusGlyph, type Icon } from "./icons";
import { pad, spread, truncate, visibleWidth, withBackground, wrap } from "./screen";
import { elapsed, statusWord } from "./words";

const RESET = "\x1b[0m";
const paint = (code: string) => (s: string) => (s ? `\x1b[${code}m${s}${RESET}` : "");

// 文字の色は端末の 16 色を使い、ユーザーの配色に合わせる。DIM（SGR 2）と明るい黒は、暗い背景で読めないことがあるので、灰色は 256 色から選ぶ
const bold = paint("1");
const gray = paint("38;5;246");
const heading = paint("1;34");
const branch = paint("36");
const red = paint("31");
const yellow = paint("33");
const matched = paint("1;4;33");
const SELECTED_BG = "\x1b[48;2;52;60;84m";
const SELECTED_BG_UNFOCUSED = "\x1b[48;2;40;43;54m";
const CURRENT_BG = "\x1b[48;2;36;39;48m";
const CONFIRM_BG = "\x1b[48;2;84;56;40m";
const STATUS_PAINT: Record<string, (s: string) => string> = { blocked: paint("1;33"), error: paint("1;31"), done: paint("1;34"), working: paint("32"), idle: gray };
const TONE = { muted: gray, strong: yellow, danger: red };

/** これより広ければ、右に詳細と会話のプレビューを出す */
const WIDE = 100;
/** 狭いときに下に出す詳細の行数（区切りを含む）。行ごとに変わると一覧が上下に揺れるので固定する */
const DETAIL_HEIGHT = 5;
const DETAIL_MIN_ROWS = 24;

export interface Screen {
  rows: BoardRow[];
  sel: number;
  top: number;
  query: string;
  filtering: boolean;
  focused: boolean;
  /** 移動しても閉じない（ペインで動いている） */
  resident: boolean;
  all: boolean;
  expanded: boolean;
  iconOf: (repositoryPath: string) => Icon;
  help: boolean;
  loaded: boolean;
  counts: ReturnType<typeof countByStatus>;
  usage: ClaudeUsage;
  confirm?: string;
  message?: { text: string; error?: boolean };
  preview: string[];
  nowMs: number;
}

export interface Size {
  columns: number;
  rows: number;
}

export function isWide(size: Size) {
  return size.columns >= WIDE;
}

/** 当てはまった文字に下線を付ける */
function highlight(text: string, words: string[], base: (s: string) => string) {
  const lower = text.toLowerCase();
  if (words.length === 0 || lower.length !== text.length) return base(text);
  const hit = new Array<boolean>(text.length).fill(false);
  for (const w of words) for (let i = lower.indexOf(w); i >= 0; i = lower.indexOf(w, i + 1)) hit.fill(true, i, i + w.length);
  let out = "";
  for (let i = 0; i < text.length; ) {
    let end = i;
    while (end < text.length && hit[end] === hit[i]) end++;
    out += (hit[i] ? matched : base)(text.slice(i, end));
    i = end;
  }
  return out;
}

/** 「github.com/owner/」はどの行も似ていて読む邪魔になるので省き、リポジトリの名前だけを出す。そこを狙って絞り込んだときは全部出す */
function repositoryName(name: string, words: string[]) {
  const short = name.slice(name.lastIndexOf("/") + 1);
  const wanted = words.some((w) => name.toLowerCase().includes(w) && !short.toLowerCase().includes(w));
  return highlight(wanted ? name.replace(/^[^/~]+\.[^/]+\//, "") : short, words, heading);
}

function repositoryLabel(ws: { path: string; name: string }, s: Screen, words: string[]) {
  const { icon, color } = s.iconOf(ws.path);
  return `${paint(`38;5;${color}`)(icon)}  ${repositoryName(ws.name, words)}`;
}

const hiddenCount = (n: number) => (n ? gray(`+${n}`) : "");
const joined = (...parts: string[]) => parts.filter(Boolean).join(" ");

function agentIcon(a: AgentNode) {
  if (!a.alive) return gray(ICON.finished);
  if (a.resumable) return yellow(ICON.resume);
  return (STATUS_PAINT[a.status] ?? gray)(statusGlyph(a.status));
}

function agentMeta(a: AgentNode, nowMs: number) {
  if (!a.alive) return gray("終了");
  if (a.resumable) return yellow("R 再開");
  // 一覧ではタイトルの幅を優先し、context は残りわずかなときだけ出す（いつもの値は詳細に出る）
  const ctx = contextUsage(a);
  const time = elapsed(a.statusMs, nowMs);
  return [ctx?.tone === "danger" ? red(`${ctx.used}%`) : "", isWaiting(a) ? STATUS_PAINT[a.status]!(time) : gray(time)].filter(Boolean).join(" ");
}

function rowText(r: BoardRow, s: Screen, words: string[], width: number): string {
  switch (r.kind) {
    case "workspace":
      return spread(repositoryLabel(r.workspace, s, words), joined(hiddenCount(r.hidden), r.waiting ? yellow(`${statusGlyph("blocked")}  ${r.waiting}`) : ""), width);
    case "worktree": {
      const color = !r.hasSession || r.headingOnly ? gray : branch;
      const name = `${gray(ICON.branch)}  ${highlight(worktreeDisplayName(r.worktree), words, color)}`;
      const commands = s.expanded || s.all ? "" : gray([...new Set(r.commands.map(commandIcon))].slice(0, 4).map((c) => `${c} `).join(" "));
      const label = r.repository ? `${repositoryLabel(r.repository.workspace, s, words)}  ${name}` : `  ${name}`;
      return spread(label, joined(r.worktree.exists ? "" : red("場所消失"), commands, hiddenCount(r.repository?.hidden ?? 0)), width);
    }
    case "agent": {
      const name = highlight(agentTitle(r.agent), words, isWaiting(r.agent) ? bold : r.agent.alive ? (t) => t : gray);
      return spread(`${r.underRepository ? "  " : "    "}${agentIcon(r.agent)}  ${r.agent.parent ? gray(`${ICON.child}  `) : ""}${name}`, agentMeta(r.agent, s.nowMs), width);
    }
    case "pane":
      return pad(`${r.underRepository ? "  " : "    "}${gray(commandIcon(r.command))}  ${highlight(r.command, words, gray)}`, width);
  }
}

function renderRow(r: BoardRow, selected: boolean, s: Screen, words: string[], width: number) {
  const text = rowText(r, s, words, width - 1);
  if (selected && isSelectable(r)) return withBackground((s.focused ? yellow : gray)("▌") + text, s.focused ? SELECTED_BG : SELECTED_BG_UNFOCUSED);
  if (isSelectable(r) && r.current) return withBackground(branch("▎") + text, CURRENT_BG);
  return ` ${text}`;
}

function gauge(percent: number, cells: number, color: (s: string) => string) {
  const filled = Math.min(cells, Math.max(percent > 0 ? 1 : 0, Math.round((percent / 100) * cells)));
  return color("━".repeat(filled)) + paint("38;5;238")("━".repeat(cells - filled));
}

/** 状態ごとの数と利用上限を 1 行に収める。幅があれば、上限に棒とリセットまでの時間を付ける */
function headerLines(s: Screen, width: number) {
  const counts = s.counts.map((c) => STATUS_PAINT[c.status]!(`${statusGlyph(c.status)} ${c.count}`)).join(" ");
  const segments = usageSegments(s.usage, Math.floor(s.nowMs / 1000)).map((u) => {
    const color = u.tone === "muted" ? paint("32") : TONE[u.tone];
    const label = gray(u.windowName.startsWith("5") ? "5h" : "週");
    return { short: `${label} ${color(`${u.used}%`)}`, full: `${label} ${gauge(u.used, 5, color)} ${u.used}% ${gray(u.timeLeft.replace(/^0d /, ""))}` };
  });
  const left = ` ${counts || bold("Agents")}${s.all ? gray(" 全部") : ""}`;
  const full = segments.map((u) => u.full).join("  ");
  const usage = visibleWidth(left) + visibleWidth(full) + 3 <= width ? full : segments.map((u) => u.short).join(" ");
  const found = s.rows.filter(isSelectable).length;
  const filter = s.filtering || s.query ? [spread(`${yellow(ICON.search)}  ${s.query}${s.filtering ? "\x1b[7m \x1b[0m" : ""}`, gray(`${found}`), width)] : [];
  return [spread(left, usage, width), ...filter];
}

function detailLines(r: BoardRow | undefined, width: number, height: number, nowMs: number) {
  const lines: string[] = [];
  if (isSelectable(r)) {
    const wt = r.worktree;
    if (r.kind === "agent") {
      const a = r.agent;
      const paintStatus = !a.alive ? gray : a.resumable ? yellow : (STATUS_PAINT[a.status] ?? gray);
      const since = elapsed(a.statusMs, nowMs);
      const ctx = contextUsage(a);
      lines.push(...wrap(agentTitle(a), width, height > 4 ? 2 : 1).map(bold));
      lines.push([paintStatus(statusWord(a) + (a.alive && a.blockedReason ? `:${a.blockedReason}` : "")), since && a.alive ? gray(since) : "", ctx ? TONE[ctx.tone](ctx.text) : "", gray(a.id)].filter(Boolean).join(" "));
      if (a.message) lines.push(...wrap(a.message.replace(/\s+/g, " "), width, 1));
    } else {
      lines.push(bold(r.kind === "pane" ? r.command : `${ICON.branch}  ${worktreeDisplayName(wt)}`));
      if (r.kind === "pane") lines.push(gray(`tmux のペイン ${r.ref}`));
      else lines.push(gray(`${wt.agents.length ? `エージェント ${wt.agents.length}` : "エージェントなし（n で起動）"}  ${r.hasSession ? "tmux セッションあり" : "tmux セッションなし"}`));
    }
    if (r.kind !== "worktree") lines.push(`${gray(ICON.branch)}  ${branch(truncate(worktreeDisplayName(wt), width - 3))}`);
    lines.push(gray(wt.path.length > width ? `${ICON.ellipsis}${wt.path.slice(-(width - 1))}` : wt.path));
  }
  return Array.from({ length: height }, (_, i) => pad(lines[i] ?? "", width));
}

const KEYS: [string, string][] = [
  ["j k ↓ ↑", "移動"],
  ["J K", "次・前の workspace"],
  ["Tab", `次の待ち ${["blocked", "error", "done"].map(statusGlyph).join("  ")}`],
  ["C-d C-u", "半画面ずつ移動"],
  ["g G", "先頭・末尾"],
  ["Enter", "そこへ移る"],
  ["/", "絞り込み"],
  ["n", "claude を起動"],
  ["R", "再開"],
  ["s", "停止・削除"],
  ["x", "tmux セッションを閉じる"],
  ["p", "ペインと空の worktree を表示"],
  ["a", "ghq の全 worktree を表示"],
  ["r", "読み直す"],
];

function helpLines(s: Screen, width: number, height: number) {
  const keys = [...KEYS, ...(s.resident ? ([["Esc", "元のペインへ戻る"], ["q", "閉じる"]] as [string, string][]) : ([["q Esc", "閉じる"]] as [string, string][]))];
  const legend = (["blocked", "error", "done", "working", "idle"] as const).map((st) => `${STATUS_PAINT[st]!(statusGlyph(st))}  ${gray({ blocked: "入力待ち", error: "エラー", done: "完了", working: "作業中", idle: "待機中" }[st])}`);
  const lines = [...keys.map(([k, what]) => ` ${pad(yellow(k), 9)} ${what}`), "", ` ${legend.slice(0, 3).join("  ")}`, ` ${legend.slice(3).join("  ")}`];
  return Array.from({ length: height }, (_, i) => pad(lines[i] ?? "", width));
}

/** 収まるところまで、先頭から順に出す */
function hintLine(hints: [string, string][], width: number) {
  let line = "";
  let used = 1;
  for (const [key, what] of hints) {
    const w = Bun.stringWidth(`${key} ${what}`) + 2;
    if (used + w > width + 2) break;
    line += `${line ? "  " : " "}${yellow(key)} ${gray(what)}`;
    used += w;
  }
  return pad(line, width);
}

function footerLine(s: Screen, width: number) {
  if (s.confirm) {
    // 狭くても答え方が切れないよう、y/N を先に置く
    return withBackground(pad(` ${yellow("y/N")} ${s.confirm}`, width), CONFIRM_BG);
  }
  if (s.message) return pad(` ${(s.message.error ? red : yellow)(truncate(s.message.text, width - 1))}`, width);
  if (s.help) return hintLine([["?", "戻る"]], width);
  if (s.filtering) return hintLine([["⏎", "移る"], ["↑ ↓", "選ぶ"], ["Esc", "やめる"]], width);
  const r = s.rows[s.sel];
  const forRow: [string, string][] = !isSelectable(r) || r.kind === "pane" ? [] : [...(r.kind === "agent" ? ([...(r.agent.resumable ? [["R", "再開"]] : []), ["s", r.agent.alive ? "停止" : "削除"]] as [string, string][]) : []), ["n", "起動"], ["x", "閉じる"]];
  return hintLine([["⏎", "移る"], ["/", "絞込"], ["Tab", "待ち"], ["?", "キー"], ...forRow], width);
}

function listLines(s: Screen, width: number, height: number) {
  const top = scrollTo(s.top, s.sel, s.rows.length, height);
  const words = filterWords(s.query);
  const lines = s.rows.slice(top, top + height).map((r, i) => renderRow(r, top + i === s.sel, s, words, width));
  if (s.rows.length === 0) lines.push(pad(gray(!s.loaded ? "  読み込み中…" : s.query ? "  当てはまる行がありません" : "  まだ何もありません（a で全 worktree）"), width));
  while (lines.length < height) lines.push(pad("", width));
  return { lines, top };
}

/** 画面の全行（ちょうど size.rows 行、どの行も幅 size.columns）と、次に使うスクロール位置 */
export function renderScreen(s: Screen, size: Size) {
  const wide = isWide(size);
  const width = wide ? Math.max(44, Math.min(72, Math.floor(size.columns * 0.42))) : size.columns - 1; // 狭いときの右の 1 桁は、境界線を消している設定でも隣のペインとくっつかないための余白
  const header = headerLines(s, width);
  const detailHeight = !wide && size.rows >= DETAIL_MIN_ROWS && !s.help ? DETAIL_HEIGHT : 0;
  const body = Math.max(1, size.rows - header.length - detailHeight - 1);
  const list = s.help ? { lines: helpLines(s, width, body), top: s.top } : listLines(s, width, body);
  const rule = (w: number) => paint("38;5;238")("─".repeat(w));
  const selected = s.rows[s.sel];
  const detail = detailHeight ? [rule(width), ...detailLines(selected, width - 2, detailHeight - 1, s.nowMs).map((l) => ` ${l} `)] : [];
  const left = [...header, ...list.lines, ...detail, footerLine(s, width)].slice(0, size.rows);
  if (!wide) return { lines: left.map((l) => `${l} `), top: list.top, pageSize: body };

  const rightWidth = size.columns - width - 3;
  const info = detailLines(selected, rightWidth, 6, s.nowMs);
  const previewHeight = Math.max(0, size.rows - info.length - 2);
  const tail = s.preview.slice(-previewHeight);
  const right = [pad("", rightWidth), ...info, rule(rightWidth), ...Array.from({ length: previewHeight }, (_, i) => pad(tail[i] ?? "", rightWidth) + RESET)];
  return { lines: left.map((l, i) => `${l} ${paint("38;5;238")("│")} ${right[i] ?? pad("", rightWidth)}`), top: list.top, pageSize: body };
}
