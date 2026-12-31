import { contextUsage } from "@herdr-tools/utils/context-usage";
import { usageSegments } from "@herdr-tools/utils/usage-segments";
import { worktreeDisplayName } from "@herdr-tools/utils/worktree-display-name";
import type { AgentNode, ClaudeUsage } from "@herdr-tools/ws-core";
import { agentAt, agentTitle, cursorAt, filterWords, isSelectable, isStop, isWaiting, scrollTo, type BoardRow, type countByStatus, type Cursor } from "./board";
import { isOpenable, type BranchChanges, type ChangeRow, type OpenCommit } from "../plans/branch-changes";
import type { PullRequestLookup, PullRequestSummary } from "../plans/pull-request";
import { isOfBranch, PR_LIST_LIMIT, type PullRequestItem } from "../plans/pull-requests";
import type { BoardPaints, Paint } from "./colors";
import { commandIcon, ICON, statusGlyph } from "./icons";
import { pad, spread, truncate, visibleWidth, withBackground, wrap } from "./screen";
import { elapsed, statusWord } from "./words";

const RESET = "\x1b[0m";

/** これより広ければ、右に詳細と会話のプレビューを出す */
const WIDE = 100;
/** 狭いときに下に出す詳細の行数（区切りを除く）。行ごとに変わると一覧が上下に揺れるので固定する */
const DETAIL_HEIGHT = 3;
const DETAIL_MIN_ROWS = 12;
/** worktree の行に並べるエージェントの印の数。これを超えたら、選んでいるものが見える範囲だけを出す */
const MAX_MARKS = 5;

export interface Screen {
  colors: BoardPaints;
  rows: BoardRow[];
  at: Cursor;
  top: number;
  query: string;
  filtering: boolean;
  /** あれば、一覧に加える worktree を ghq 全体から探している。loaded は、ghq 全体を読み終えたか */
  adding?: { loaded: boolean };
  focused: boolean;
  /** 移動しても閉じない（ペインで動いている） */
  resident: boolean;
  all: boolean;
  expanded: boolean;
  help: boolean;
  /** 選んでいる worktree のブランチのプルリクエスト。まだ調べていない・プルリクエストを出すブランチでないなら undefined */
  pullRequest?: PullRequestLookup;
  /** あれば、一覧の代わりに worktree の変更とコミットを出す */
  changes?: ChangesScreen;
  /** あれば、一覧の代わりにリポジトリのプルリクエストを出す（changes とは同時に出さない） */
  pullRequests?: PullRequestsScreen;
  loaded: boolean;
  counts: ReturnType<typeof countByStatus>;
  usage: ClaudeUsage;
  confirm?: string;
  message?: { text: string; error?: boolean };
  preview: string[];
  nowMs: number;
}

export interface ChangesScreen {
  /** worktree の場所 */
  path: string;
  repository: string;
  branch: string;
  /** まだ読めていなければ undefined */
  data?: BranchChanges;
  open?: OpenCommit;
  /** data と open から組んだ行 */
  rows: ChangeRow[];
  sel: number;
  top: number;
}

export interface PullRequestsScreen {
  /** workspace のパス */
  workspace: string;
  /** gh を実行する worktree の場所 */
  path: string;
  repository: string;
  /** このブランチのものを先頭に出す */
  branch?: string;
  /** マージ・クローズしたものも出す */
  all: boolean;
  query: string;
  filtering: boolean;
  /** まだ読めていなければ undefined */
  items?: PullRequestItem[];
  error?: string;
  /** items を絞り込んで並べたもの */
  rows: PullRequestItem[];
  sel: number;
  top: number;
}

export interface Size {
  columns: number;
  rows: number;
}

export function isWide(size: Size) {
  return size.columns >= WIDE;
}

/** 当てはまった文字に下線を付ける */
function highlight(text: string, words: string[], base: Paint, matched: Paint) {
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
function repositoryLabel(name: string, words: string[], c: BoardPaints) {
  const short = name.slice(name.lastIndexOf("/") + 1);
  const wanted = words.some((w) => name.toLowerCase().includes(w) && !short.toLowerCase().includes(w));
  return highlight(wanted ? name.replace(/^[^/~]+\.[^/]+\//, "") : short, words, c.repository, c.matched);
}

const joined = (...parts: string[]) => parts.filter(Boolean).join(" ");

function agentMark(a: AgentNode, c: BoardPaints) {
  if (!a.alive) return c.dim(ICON.finished);
  if (a.resumable) return c.dim(ICON.resume);
  return c.mark(a.status)(statusGlyph(a.status));
}

/** 人を待っているエージェントの、待たせている時間（急ぐ行にだけ数字が残るよう、ほかの状態では出さない） */
function agentMeta(a: AgentNode, s: Screen) {
  return isWaiting(a) ? s.colors.status(a.status)(elapsed(a.statusMs, s.nowMs)) : "";
}

/** worktree の行の右側: エージェントの印と、指している（指していなければいちばん急ぐ）エージェントの時間。印と時間の桁は、どの行でもそろえる */
function agentMarks(r: Extract<BoardRow, { kind: "worktree" }>, ref: string | undefined, rows: BoardRow[], row: number, s: Screen) {
  if (r.agents.length === 0) return "";
  const at = r.agents.findIndex((a) => a.id === ref);
  const from = Math.max(0, Math.min(at - MAX_MARKS + 1, r.agents.length - MAX_MARKS));
  const shown = r.agents.slice(from, from + MAX_MARKS);
  const rest = r.agents.length - shown.length;
  // 字形は後ろの空白へはみ出すので、印ごとに空白を付けて 2 桁にする
  const marks = shown.map((a) => {
    const mark = `${agentMark(a, s.colors)} `;
    return a.id === ref && r.agents.length > 1 ? withBackground(mark, s.colors.bg.stop) : mark;
  });
  const main = agentAt(r, ref) ?? agentAt(r, cursorAt(rows, row).ref);
  const meta = main ? agentMeta(main, s) : "";
  return `${rest ? s.colors.dim(`+${rest} `) : ""}${marks.join("")}${" ".repeat(Math.max(0, 3 - visibleWidth(meta)))}${meta}`;
}

/** 畳んでいても、待っているエージェントがいることは見えるようにする */
function waitingCount(waiting: AgentNode[], c: BoardPaints) {
  const urgent = waiting[0];
  return urgent ? c.status(urgent.status)(`${statusGlyph(urgent.status)} ${waiting.length}`) : "";
}

function rowText(r: BoardRow, row: number, ref: string | undefined, s: Screen, words: string[], width: number): string {
  const c = s.colors;
  const hiddenCount = (n: number) => (n ? c.dim(`+${n}`) : "");
  switch (r.kind) {
    case "workspace":
      return spread(repositoryLabel(r.workspace.name, words, c), r.folded ? joined(waitingCount(r.waiting, c), c.dim(`${ICON.folded} ${r.workspace.worktrees.length}`)) : hiddenCount(r.hidden), width);
    case "worktree": {
      const color = !r.hasSession || r.headingOnly ? c.dim : r.worktree.isMain ? c.mainBranch : c.branch;
      const icon = `${(r.hasSession ? c.branch : c.dim)(ICON.branch)} `;
      const name = `${ref === r.ref && r.agents.length > 0 ? withBackground(icon, c.bg.stop) : icon} ${highlight(worktreeDisplayName(r.worktree), words, color, c.matched)}`;
      return spread(` ${name}`, joined(r.worktree.exists ? "" : c.danger("missing"), agentMarks(r, ref, s.rows, row, s)), width);
    }
    case "agent": {
      const name = highlight(agentTitle(r.agent), words, isWaiting(r.agent) ? c.strong : r.agent.alive ? c.text : c.dim, c.matched);
      return spread(`  ${agentMark(r.agent, c)}  ${r.agent.parent ? c.dim(`${ICON.child}  `) : ""}${name}`, agentMeta(r.agent, s), width);
    }
    case "pane":
      return pad(`  ${c.muted(commandIcon(r.command))}  ${highlight(r.command, words, c.muted, c.matched)}`, width);
  }
}

function renderRow(r: BoardRow, row: number, s: Screen, words: string[], width: number) {
  const { bg, strong, dim, branch } = s.colors;
  const selected = row === s.at.row && isStop(r);
  const text = rowText(r, row, selected ? s.at.ref : undefined, s, words, width - 1);
  if (selected) return withBackground((s.focused ? strong : dim)("▌") + text, s.focused ? bg.selected : bg.selectedUnfocused);
  if (isStop(r) && r.current) return branch("▎") + text;
  return ` ${text}`;
}

function gauge(percent: number, cells: number, color: Paint, track: Paint) {
  const filled = Math.min(cells, Math.max(percent > 0 ? 1 : 0, Math.round((percent / 100) * cells)));
  return color("━".repeat(filled)) + track("━".repeat(cells - filled));
}

/** 状態ごとの数と利用上限を 1 行に収める。上限は、幅に応じて棒・枠の名前を省く */
function headerLines(s: Screen, width: number) {
  const c = s.colors;
  const counts = s.counts.map((n) => c.status(n.status)(`${statusGlyph(n.status)} ${n.count}`)).join(" ");
  const segments = usageSegments(s.usage, Math.floor(s.nowMs / 1000)).map((u) => {
    const used = c.tone[u.tone](`${u.used}%`);
    const label = c.dim(u.windowName.startsWith("5") ? "5h" : "7d");
    return { bare: used, short: `${label} ${used}`, full: `${label} ${gauge(u.used, 5, c.tone[u.tone], c.rule)} ${used} ${c.dim(u.timeLeft.replace(/^0d /, ""))}` };
  });
  const left = ` ${counts || c.strong("Agents")}${s.all ? c.dim(" all") : ""}`;
  const candidates = [segments.map((u) => u.full).join("  "), segments.map((u) => u.short).join(" "), segments.map((u) => u.bare).join(" ")];
  const usage = candidates.find((text) => visibleWidth(left) + visibleWidth(text) + 1 <= width) ?? "";
  if (s.changes) return [spread(left, usage, width)];
  const found = s.pullRequests ? s.pullRequests.rows.length : s.rows.filter(isSelectable).length;
  const { query, filtering } = s.pullRequests ?? s;
  const filter = filtering || query ? [spread(`${c.accent(s.adding ? "+" : ICON.search)}  ${query}${filtering ? "\x1b[7m \x1b[0m" : ""}`, c.dim(`${found}`), width)] : [];
  return [spread(left, usage, width), ...filter];
}

const PR_STATE: Record<PullRequestSummary["state"], [word: string, paint: (c: BoardPaints) => Paint]> = {
  open: ["Open", (c) => c.added],
  approved: ["Approved", (c) => c.added],
  changes: ["Needs fix", (c) => c.danger],
  draft: ["Draft", (c) => c.muted],
  merged: ["Merged", (c) => c.repository],
  closed: ["Closed", (c) => c.danger],
};
const CI_STATUS = { failed: "error", running: "working", passed: "done" };

function pullRequestLine(s: Screen) {
  const c = s.colors;
  const found = s.pullRequest;
  if (!found) return "";
  if (found.kind !== "found") return c.dim(`${ICON.pullRequest}  ${found.kind === "none" ? "No PR" : "PR unavailable"}`);
  return summaryLine(found.pr, c);
}

/** 終わったものの CI は、もう見ることが無いので出さない */
function ciMark({ ci, state }: PullRequestSummary, c: BoardPaints) {
  if (!ci || state === "merged" || state === "closed") return "";
  return { failed: c.danger, running: c.status("working"), passed: c.added }[ci](statusGlyph(CI_STATUS[ci]));
}

function summaryLine(pr: PullRequestSummary, c: BoardPaints) {
  const [word, paint] = PR_STATE[pr.state];
  const ci = ciMark(pr, c);
  return joined(paint(c)(`${ICON.pullRequest}  #${pr.number} ${word}`), ci && `${c.muted("CI")} ${ci}`);
}

/** 状態は番号の色でも分かるので、狭いときは語を省いて題名に幅を使う */
const PR_WORD_MIN_WIDTH = 40;
const PR_WORDS_SHOWN: ReadonlySet<PullRequestSummary["state"]> = new Set<PullRequestSummary["state"]>(["draft", "changes", "approved", "merged", "closed"]);

function pullRequestRowText(pr: PullRequestItem, s: Screen, words: string[], numberWidth: number, width: number) {
  const c = s.colors;
  const [word, paint] = PR_STATE[pr.state];
  const shownWord = width >= PR_WORD_MIN_WIDTH && PR_WORDS_SHOWN.has(pr.state) ? paint(c)(word) : "";
  const title = highlight(pr.title, words, pr.state === "merged" || pr.state === "closed" ? c.muted : c.text, c.matched);
  return spread(`${paint(c)(`#${pr.number}`.padStart(numberWidth))} ${title}`, joined(shownWord, `${ciMark(pr, c) || " "} ${c.dim(elapsed(pr.updatedMs, s.nowMs).padStart(3))}`), width);
}

function pullRequestLines(s: Screen, v: PullRequestsScreen, width: number, height: number) {
  const c = s.colors;
  const count = v.items ? `${v.items.length}${v.items.length === PR_LIST_LIMIT ? "+" : ""}` : "";
  const title = spread(`${c.accent("‹")} ${c.repository(v.repository)} ${c.muted(`${ICON.pullRequest}  ${v.all ? "All PRs" : "Open PRs"}`)}`, c.dim(count), width);
  const top = scrollTo(v.top, v.sel, v.rows.length, height - 1);
  const words = filterWords(v.query);
  const numberWidth = Math.max(0, ...v.rows.map((pr) => `#${pr.number}`.length));
  const rows = v.rows.slice(top, top + height - 1).map((pr, i) => {
    const text = pullRequestRowText(pr, s, words, numberWidth, width - 1);
    if (top + i === v.sel) return withBackground((s.focused ? c.strong : c.dim)("▌") + text, s.focused ? c.bg.selected : c.bg.selectedUnfocused);
    return (isOfBranch(pr, v.branch) ? c.branch("▎") : " ") + text;
  });
  const empty = !v.items ? "Loading…" : v.query ? "No matches" : v.all ? "No PRs" : "No open PRs (a: all)";
  // 前に読めた一覧があれば、読み直しに失敗しても出しておく
  const note = v.rows.length > 0 ? [] : v.error ? wrap(v.error, width - 1, 3).map((l) => c.danger(l)) : [c.dim(empty)];
  const lines = [...rows, ...note.map((l) => pad(` ${l}`, width))];
  return { lines: [title, ...Array.from({ length: height - 1 }, (_, i) => lines[i] ?? pad("", width))], top };
}

function pullRequestBrief(s: Screen, v: PullRequestsScreen, width: number) {
  const c = s.colors;
  const pr = v.rows[v.sel];
  if (!pr) return ["", "", ""];
  return [c.strong(truncate(pr.title, width)), joined(summaryLine(pr, c), c.muted(pr.author)), joined(pr.fork ? c.dim("fork") : "", c.branch(pr.head), c.dim(`→ ${pr.base}`))];
}

function workspaceBrief(r: Extract<BoardRow, { kind: "workspace" }>, c: BoardPaints, width: number) {
  return [c.strong(truncate(r.workspace.name, width)), c.dim(`${r.workspace.worktrees.length} worktree${r.workspace.worktrees.length > 1 ? "s" : ""} (Enter to ${r.folded ? "open" : "fold"})`)];
}

/** 狭いときの詳細。1 行目に何の作業か、2 行目に状態と理由（この下に、プルリクエストの行が続く） */
function briefLines(s: Screen, width: number) {
  const c = s.colors;
  const r = s.rows[s.at.row];
  if (r?.kind === "workspace" && r.foldable) return workspaceBrief(r, c, width);
  if (!isSelectable(r)) return ["", ""];
  const a = agentAt(r, s.at.ref);
  if (a) {
    const ctx = contextUsage(a);
    const reason = a.alive ? (a.message?.replace(/\s+/g, " ") ?? a.blockedReason ?? "") : "";
    return [c.strong(truncate(agentTitle(a), width)), joined(agentStatusPaint(a, c)(statusWord(a)), a.alive && !a.resumable && !isWaiting(a) ? c.dim(elapsed(a.statusMs, s.nowMs)) : "", ctx && ctx.tone !== "muted" ? c.tone[ctx.tone](`${ctx.used}%`) : "", a.resumable ? c.muted("R to resume") : c.muted(reason))];
  }
  if (r.kind === "pane") return [c.strong(r.command), c.dim(`tmux pane ${r.ref}`)];
  return [c.strong(truncate(worktreeDisplayName(r.worktree), width)), s.pullRequest?.kind === "found" ? c.text(truncate(s.pullRequest.pr.title, width)) : c.dim(tailOf(r.worktree.path, width))];
}

function agentStatusPaint(a: AgentNode, c: BoardPaints): Paint {
  return !a.alive ? c.dim : a.resumable ? c.text : c.status(a.status);
}

const tailOf = (path: string, width: number) => (path.length > width ? `${ICON.ellipsis}${path.slice(-(width - 1))}` : path);

const SECTION = { uncommitted: "Uncommitted changes", commits: "Commits" };
const STAGED = { yes: "staged", partly: "partly staged", no: "" };
const MARK_WORD: Record<string, string> = { M: "Modified", A: "Added", D: "Deleted", R: "Renamed", C: "Copied", T: "Type changed", U: "Conflict", "?": "Untracked" };

function markPaint(mark: string, c: BoardPaints): Paint {
  return mark === "A" || mark === "?" ? c.added : mark === "D" || mark === "U" ? c.danger : mark === "R" || mark === "C" ? c.accent : c.status("working");
}

function amount(f: { add?: number; del?: number }, c: BoardPaints) {
  return joined(f.add ? c.added(`+${f.add}`) : "", f.del ? c.danger(`-${f.del}`) : "");
}

function changeRowText(r: ChangeRow, s: Screen, width: number) {
  const c = s.colors;
  switch (r.kind) {
    case "heading":
      return spread(c.muted(SECTION[r.section]) + (r.base ? c.dim(` since ${r.base}`) : ""), c.dim(`${r.count}`), width);
    case "note":
      return pad(c.dim(`   ${r.text}`), width);
    case "file": {
      const slash = r.file.path.lastIndexOf("/");
      const folder = slash < 0 ? "" : ` ${c.dim(r.file.path.slice(0, slash))}`;
      return spread(`${r.source.kind === "commit" ? "   " : " "}${markPaint(r.file.mark, c)(r.file.mark)} ${c.text(r.file.path.slice(slash + 1))}${folder}`, amount(r.file, c), width);
    }
    case "commit":
      return spread(` ${c.text(r.commit.subject)}`, c.dim(elapsed(r.commit.timeSec * 1000, s.nowMs)), width);
  }
}

function changeLines(s: Screen, v: ChangesScreen, width: number, height: number) {
  const c = s.colors;
  const title = pad(`${c.accent("‹")} ${c.repository(v.repository)} ${c.branch(ICON.branch)}  ${c.branch(v.branch)}`, width);
  const rows = v.rows;
  const top = scrollTo(v.top, v.sel, rows.length, height - 1);
  const lines = rows.slice(top, top + height - 1).map((r, i) => {
    const text = changeRowText(r, s, width - 1);
    return top + i === v.sel && isOpenable(r) ? withBackground((s.focused ? c.strong : c.dim)("▌") + text, s.focused ? c.bg.selected : c.bg.selectedUnfocused) : ` ${text}`;
  });
  if (!v.data) lines.push(pad(c.dim(" Loading…"), width));
  while (lines.length < height - 1) lines.push(pad("", width));
  return { lines: [title, ...lines], top };
}

function changeBrief(s: Screen, v: ChangesScreen, width: number) {
  const c = s.colors;
  const r = v.rows[v.sel];
  if (r?.kind === "file") return [c.strong(tailOf(r.file.path, width)), joined(markPaint(r.file.mark, c)(MARK_WORD[r.file.mark] ?? r.file.mark), amount(r.file, c), c.muted(STAGED[r.file.staged ?? "no"]), r.file.oldPath ? c.dim(`← ${r.file.oldPath}`) : "")];
  if (r?.kind === "commit") return [c.strong(truncate(r.commit.subject, width)), joined(c.accent(r.commit.short), c.dim(elapsed(r.commit.timeSec * 1000, s.nowMs)), c.muted(r.commit.author))];
  return ["", ""];
}

/** 広いときの詳細 */
function detailLines(s: Screen, width: number, height: number) {
  const c = s.colors;
  const lines: string[] = [];
  const r = s.rows[s.at.row];
  if (r?.kind === "workspace" && r.foldable) lines.push(...workspaceBrief(r, c, width));
  if (isSelectable(r)) {
    const wt = r.worktree;
    const a = agentAt(r, s.at.ref);
    if (a) {
      const since = elapsed(a.statusMs, s.nowMs);
      const ctx = contextUsage(a);
      lines.push(...wrap(agentTitle(a), width, 2).map(c.strong));
      lines.push(joined(agentStatusPaint(a, c)(statusWord(a) + (a.alive && a.blockedReason ? `:${a.blockedReason}` : "")), since && a.alive ? c.dim(since) : "", ctx ? c.tone[ctx.tone](ctx.text) : "", c.dim(a.id)));
      if (a.message) lines.push(...wrap(a.message.replace(/\s+/g, " "), width, 1).map(c.text));
    } else if (r.kind === "pane") lines.push(c.strong(r.command), c.dim(`tmux pane ${r.ref}`));
    else lines.push(c.dim(`${wt.agents.length ? `${wt.agents.length} agent${wt.agents.length > 1 ? "s" : ""}` : "No agents (n to start)"}  ${r.kind === "worktree" && r.hasSession ? "tmux session" : "no tmux session"}`));
    lines.push(`${c.branch(ICON.branch)}  ${c.branch(truncate(worktreeDisplayName(wt), width - 3))}`, c.dim(tailOf(wt.path, width)), pullRequestLine(s));
    if (s.pullRequest?.kind === "found") lines.push(c.text(truncate(s.pullRequest.pr.title, width)));
  }
  return Array.from({ length: height }, (_, i) => pad(lines[i] ?? "", width));
}

const CHANGE_KEYS: [string, string][] = [
  ["j k ↓ ↑", "Move"],
  ["J K", "Next/prev section"],
  ["C-d C-u", "Half page"],
  ["g G", "First / last"],
  ["Enter", "Diff / files"],
  ["o", "Commit diff"],
  ["b", "Open on GitHub"],
  ["r", "Reload"],
  ["l h", "Open/close files"],
  ["d Esc", "Back to list"],
  ["q", "Close"],
];

const PULL_REQUEST_KEYS: [string, string][] = [
  ["j k ↓ ↑", "Move"],
  ["C-d C-u", "Half page"],
  ["g G", "First / last"],
  ["Enter b", "Open on GitHub"],
  ["/", "Filter"],
  ["w", "Go to worktree"],
  ["a", "Open only / all"],
  ["r", "Reload"],
  ["P Esc", "Back to list"],
  ["q", "Close"],
];

const KEYS: [string, string][] = [
  ["j k ↓ ↑", "Move"],
  ["h l ← →", "Select in row"],
  ["J K", "Next/prev repo"],
  ["Tab", `Waiting ${["blocked", "error", "done"].map(statusGlyph).join("  ")}`],
  ["C-d C-u", "Half page"],
  ["g G", "First / last"],
  ["Enter", "Go / fold repo"],
  ["/", "Filter"],
  ["+", "Add worktree"],
  ["n", "Start claude"],
  ["R", "Resume"],
  ["s", "Stop / delete"],
  ["x", "Close / remove"],
  ["d", "Changes, commits"],
  ["P", "Pull requests"],
  ["b", "Open on GitHub"],
  ["p", "Detailed rows"],
  ["a", "All ghq worktrees"],
  ["r", "Reload"],
];

function helpLines(s: Screen, width: number, height: number) {
  const c = s.colors;
  if (s.changes || s.pullRequests) {
    const lines = (s.changes ? CHANGE_KEYS : PULL_REQUEST_KEYS).map(([k, what]) => ` ${pad(c.accent(k), 8)} ${c.text(what)}`);
    return Array.from({ length: height }, (_, i) => pad(lines[i] ?? "", width));
  }
  const keys = [...KEYS, ...(s.resident ? ([["Esc", "Back to pane"], ["q", "Close"]] as [string, string][]) : ([["q Esc", "Close"]] as [string, string][]))];
  const legend = (["blocked", "error", "done", "working", "idle"] as const).map((st) => `${c.status(st)(statusGlyph(st))}  ${c.muted({ blocked: "Waiting", error: "Error", done: "Done", working: "Working", idle: "Idle" }[st])}`);
  const lines = [...keys.map(([k, what]) => ` ${pad(c.accent(k), 8)} ${c.text(what)}`), "", ` ${legend.slice(0, 2).join("  ")}`, ` ${legend.slice(2, 4).join("  ")}`, ` ${legend[4]}`];
  return Array.from({ length: height }, (_, i) => pad(lines[i] ?? "", width));
}

/** 確認と知らせ。ふだんは場所を取らず、出すときだけ画面の下の行に重ねる */
function noticeLines(s: Screen, width: number): string[] {
  const c = s.colors;
  // 狭くても答え方が切れないよう、y/N を先に置く
  if (s.confirm) return wrap(`y/N ${s.confirm}`, width - 1, DETAIL_HEIGHT).map((l) => withBackground(pad(` ${c.strong(l)}`, width), c.bg.confirm));
  if (s.message) return wrap(s.message.text, width - 1, DETAIL_HEIGHT).map((l) => pad(` ${(s.message!.error ? c.danger : c.accent)(l)}`, width));
  return [];
}

function listLines(s: Screen, width: number, height: number) {
  const top = scrollTo(s.top, s.at.row, s.rows.length, height);
  const words = filterWords(s.query);
  const lines = s.rows.slice(top, top + height).map((r, i) => renderRow(r, top + i, s, words, width));
  if (s.rows.length === 0) lines.push(pad(s.colors.dim(!(s.adding ?? s).loaded ? " Loading…" : s.query ? " No matches" : s.adding ? " Type to search ghq" : " Nothing yet (+: add)"), width));
  while (lines.length < height) lines.push(pad("", width));
  return { lines, top };
}

/** 画面の全行（ちょうど size.rows 行、どの行も幅 size.columns）と、次に使うスクロール位置 */
export function renderScreen(s: Screen, size: Size) {
  const { rule } = s.colors;
  const wide = isWide(size);
  const width = wide ? Math.max(40, Math.min(56, Math.floor(size.columns * 0.36))) : size.columns - 1; // 狭いときの右の 1 桁は、境界線を消している設定でも隣のペインとくっつかないための余白
  const header = headerLines(s, width);
  const brieflyIn = (w: number) => (s.pullRequests ? pullRequestBrief(s, s.pullRequests, w) : [...(s.changes ? changeBrief(s, s.changes, w) : briefLines(s, w)), pullRequestLine(s)]);
  const brief = !wide && size.rows >= DETAIL_MIN_ROWS && !s.help ? [`${rule("─".repeat(width - 3))} ${s.colors.dim("?")} `, ...brieflyIn(width - 1).map((l) => pad(` ${l}`, width))] : [];
  const body = Math.max(1, size.rows - header.length - brief.length);
  const list = s.help ? { lines: helpLines(s, width, body), top: s.top } : s.pullRequests ? pullRequestLines(s, s.pullRequests, width, body) : s.changes ? changeLines(s, s.changes, width, body) : listLines(s, width, body);
  const left = [...header, ...list.lines, ...brief].slice(0, size.rows);
  const notice = noticeLines(s, width);
  // 詳細の行のうち、上から重ねる。詳細を出していなければ、いちばん下に重ねる
  left.splice(left.length - (brief.length ? DETAIL_HEIGHT : notice.length), notice.length, ...notice);
  if (!wide) return { lines: left.map((l) => `${l} `), top: list.top, pageSize: body };

  const rightWidth = size.columns - width - 3;
  const replaced = !!s.changes || !!s.pullRequests;
  const info = replaced ? [...brieflyIn(rightWidth), "", "", "", "", ""].map((l) => pad(l, rightWidth)) : detailLines(s, rightWidth, 8);
  const previewHeight = Math.max(0, size.rows - info.length - 2);
  const tail = (replaced ? [] : s.preview).slice(-previewHeight);
  const right = [pad("", rightWidth), ...info, rule("─".repeat(rightWidth)), ...Array.from({ length: previewHeight }, (_, i) => pad(tail[i] ?? "", rightWidth) + RESET)];
  return { lines: left.map((l, i) => `${l} ${rule("│")} ${right[i] ?? pad("", rightWidth)}`), top: list.top, pageSize: body };
}
