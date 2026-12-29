import { worktreeDisplayName } from "@herdr-tools/utils/worktree-display-name";
import { attentionRank, type AgentNode, type AgentStatus, type Tree, type WorkspaceNode, type WorktreeNode } from "@herdr-tools/ws-core";
import type { TmuxIndex } from "../tmux-index";
import { statusSearchText } from "./words";

/**
 * 一覧（ws ui / ws sidebar）の行と、カーソルの動き。I/O は無い。
 * 並びは木の順（workspace・worktree・エージェントの名前順）で固定する。status が変わるたびに並べ替えると、
 * 選ぼうとした行がカーソルの下から逃げるため。待っているエージェントは、並べ替えずに Tab で飛べるようにする
 */
interface Selectable {
  /** ws go に渡す ref。更新の前後で同じ行を見分けるのにも使う */
  ref: string;
  worktree: WorktreeNode;
  current: boolean;
  /** 絞り込みに自分は当てはまらず、下の行の見出しとして残っている。カーソルは止まらない */
  headingOnly: boolean;
}

/**
 * カーソル。worktree の行は、worktree 自身と中のエージェントのどれかを指すので、行の番号に加えて ref を持つ。
 * ref は ws go に渡せる（選べる行が無ければ無い）
 */
export interface Cursor {
  row: number;
  ref?: string;
}

/** underRepository は、上の worktree の行が見出しを兼ねていて、1 段浅く置けること */
type Nested = Selectable & { underRepository?: boolean };

export type BoardRow =
  | { kind: "workspace"; workspace: WorkspaceNode; waiting: number; hidden: number }
  /** repository があれば、workspace の見出しを兼ねる行（見せる worktree が 1 つだけのとき） */
  | ({ kind: "worktree"; hasSession: boolean; paneIds: string[]; /** 行の中にアイコンで並べるエージェント（詳しい表示では自分の行を持つので空） */ agents: AgentNode[]; /** 今いるところ（行の中のエージェントか、worktree 自身） */ currentRef?: string; repository?: { workspace: WorkspaceNode; hidden: number } } & Selectable)
  | ({ kind: "agent"; agent: AgentNode; attached: boolean } & Nested)
  | ({ kind: "pane"; command: string } & Nested);

export interface BoardOptions {
  query?: string;
  /** エージェントとペインにも 1 行ずつ使い、エージェントもセッションも無い worktree も出す */
  expanded?: boolean;
}

export type SelectableRow = Extract<BoardRow, Selectable>;

export function agentTitle(a: AgentNode) {
  return a.title ?? (a.name === a.id ? a.id.replace(/^t(\d+)$/, "agent-$1") : a.name);
}

/** 人の番になっている（入力待ち・エラー・応答を終えた） */
const WAITING: ReadonlySet<AgentStatus> = new Set<AgentStatus>(["blocked", "error", "done"]);

export function isWaiting(a: AgentNode) {
  return a.alive && !a.resumable && WAITING.has(a.status);
}

export function filterWords(query: string) {
  return query.toLowerCase().split(/\s+/).filter(Boolean);
}

function rowsOfWorktree(ws: WorkspaceNode, wt: WorktreeNode, idx: TmuxIndex, words: string[], detailed: boolean) {
  const place = [ws.name, wt.branch ?? "", worktreeDisplayName(wt)];
  const matches = (...texts: string[]) => {
    const text = [...place, ...texts].join("\n").toLowerCase();
    return words.every((w) => text.includes(w));
  };
  const agents = wt.agents
    .filter((a) => matches(a.id, a.name, a.title ?? "", a.status, statusSearchText(a)))
    .map((agent) => ({ kind: "agent" as const, ref: agent.id, agent, worktree: wt, attached: idx.isAttached(agent.id), current: idx.isCurrentAgent(agent.id), headingOnly: false }));
  const allPanes = idx.otherPanesOf(wt.path);
  const panes = (detailed ? allPanes : [])
    .filter((p) => matches(p.command))
    .map((p) => ({ kind: "pane" as const, ref: p.paneId, command: p.command, worktree: wt, current: p.current, headingOnly: false }));
  const itself = matches();
  const currentRef = agents.find((a) => a.current)?.ref ?? (allPanes.some((p) => p.current) ? wt.path : undefined);
  if (!itself && agents.length + panes.length === 0) return undefined;
  const heading = {
    kind: "worktree" as const,
    ref: wt.path,
    worktree: wt,
    hasSession: !!idx.sessionOf(wt.path),
    paneIds: allPanes.map((p) => p.paneId),
    agents: detailed ? [] : wt.agents,
    current: !detailed && currentRef !== undefined,
    currentRef,
    headingOnly: !itself,
  };
  return { heading, children: detailed ? [...agents, ...panes] : [] };
}

function inUse(wt: WorktreeNode, idx: TmuxIndex) {
  return wt.agents.length > 0 || !!idx.sessionOf(wt.path) || !wt.exists;
}

export function boardRows(tree: Tree, idx: TmuxIndex, { query = "", expanded = false }: BoardOptions = {}): BoardRow[] {
  const words = filterWords(query);
  // 絞り込み中は、タイトルやコマンド名で当てはまったものが見えるよう、行に広げる
  const detailed = expanded || words.length > 0;
  return tree.workspaces.flatMap((workspace): BoardRow[] => {
    const used = workspace.worktrees.filter((wt) => inUse(wt, idx));
    const shown = detailed || used.length === 0 ? workspace.worktrees : used;
    const hidden = workspace.worktrees.length - shown.length;
    const found = shown.flatMap((wt) => rowsOfWorktree(workspace, wt, idx, words, detailed) ?? []);
    if (found.length === 0) return [];
    if (found.length === 1) return [{ ...found[0]!.heading, repository: { workspace, hidden } }, ...found[0]!.children.map((c) => ({ ...c, underRepository: true }))];
    const waiting = workspace.worktrees.flatMap((wt) => wt.agents).filter(isWaiting).length;
    return [{ kind: "workspace", workspace, waiting, hidden }, ...found.flatMap((f) => [f.heading, ...f.children])];
  });
}

export function isSelectable(r: BoardRow | undefined): r is SelectableRow {
  return !!r && r.kind !== "workspace" && !r.headingOnly;
}

/** 行の中で選べるもの。左から順 */
function refsIn(r: BoardRow | undefined) {
  if (!isSelectable(r)) return [];
  return r.kind === "worktree" ? [r.ref, ...r.agents.map((a) => a.id)] : [r.ref];
}

const urgentFirst = (a: AgentNode, b: AgentNode) => Number(isWaiting(b)) - Number(isWaiting(a)) || Number(b.alive) - Number(a.alive) || attentionRank(a) - attentionRank(b);

/** 行に来たときに指すもの。エージェントがいれば、いちばん急ぐもの */
export function cursorAt(rows: BoardRow[], row: number): Cursor {
  const r = rows[row];
  if (!isSelectable(r)) return { row };
  return { row, ref: (r.kind === "worktree" ? [...r.agents].sort(urgentFirst)[0]?.id : undefined) ?? r.ref };
}

/** カーソルが指しているエージェント */
export function agentAt(r: BoardRow | undefined, ref: string | undefined) {
  if (r?.kind === "agent") return r.agent;
  return r?.kind === "worktree" ? r.agents.find((a) => a.id === ref) : undefined;
}

/** 行の中で左右に動く。端で止まる */
export function moveInRow(rows: BoardRow[], at: Cursor, delta: 1 | -1): Cursor {
  const refs = refsIn(rows[at.row]);
  const i = refs.indexOf(at.ref ?? "");
  return i < 0 ? at : { row: at.row, ref: refs[Math.max(0, Math.min(refs.length - 1, i + delta))] };
}

const indexesOf = (rows: BoardRow[], ok: (r: BoardRow) => boolean) => rows.flatMap((r, i) => (ok(r) ? [i] : []));

/** delta 行ぶん（選べる行だけを数えて）動く。端で止まる */
export function moveBy(rows: BoardRow[], from: number, delta: number) {
  return moveAmong(indexesOf(rows, isSelectable), from, delta);
}

/** 止まれる行の番号（stops。小さい順）の中で、delta だけ動く */
export function moveAmong(stops: number[], from: number, delta: number) {
  if (stops.length === 0) return 0;
  const at = stops.findIndex((i) => i >= from);
  const here = at < 0 ? stops.length - 1 : at;
  return stops[Math.max(0, Math.min(stops.length - 1, here + delta))]!;
}

function waitingAgents(rows: BoardRow[]) {
  return rows.flatMap((r, row) => (r.kind === "agent" ? [r.agent] : r.kind === "worktree" ? r.agents : []).filter(isWaiting).map((agent) => ({ row, ref: agent.id, agent })));
}

/** 次（delta が負なら前）の待っているエージェントへ。端では反対の端へ回る。無ければ動かない */
export function moveToWaiting(rows: BoardRow[], at: Cursor, delta: 1 | -1): Cursor {
  const place = (c: Cursor) => c.row * 1000 + refsIn(rows[c.row]).indexOf(c.ref ?? "");
  const stops = waitingAgents(rows).map(({ row, ref }) => ({ row, ref }));
  const ahead = delta > 0 ? stops.find((c) => place(c) > place(at)) : stops.findLast((c) => place(c) < place(at));
  return ahead ?? stops.at(delta > 0 ? 0 : -1) ?? at;
}

/** 次の workspace の先頭の行へ。前へは、今の workspace の途中ならその先頭へ、先頭なら 1 つ前の workspace へ */
export function moveToWorkspace(rows: BoardRow[], from: number, delta: 1 | -1) {
  const tops = indexesOf(rows, (r) => r.kind === "workspace" || (r.kind === "worktree" && !!r.repository)).map((i) => moveBy(rows, i, 0));
  return (delta > 0 ? tops.find((i) => i > from) : tops.findLast((i) => i < from)) ?? from;
}

/** 開いたとき: いちばん急ぐ待っているエージェント → 今いるところ → 先頭 */
export function initialCursor(rows: BoardRow[]): Cursor {
  const urgent = waitingAgents(rows).sort((a, b) => attentionRank(a.agent) - attentionRank(b.agent))[0];
  return urgent ? { row: urgent.row, ref: urgent.ref } : (currentCursor(rows) ?? cursorAt(rows, moveBy(rows, 0, 0)));
}

/** 今いるところ */
export function currentCursor(rows: BoardRow[]): Cursor | undefined {
  const row = rows.findIndex((r) => isSelectable(r) && r.current);
  const r = rows[row];
  return isSelectable(r) ? { row, ref: r.kind === "worktree" ? r.currentRef : r.ref } : undefined;
}

/** 一覧を読み直しても、詳しい表示に切り替えても、同じものを選び続ける。消えていたら、同じ位置にいちばん近い行 */
export function reselect(rows: BoardRow[], at: Cursor): Cursor {
  if (at.ref !== undefined) {
    const same = rows.findIndex((r) => refsIn(r).includes(at.ref!));
    if (same >= 0) return { row: same, ref: at.ref };
    // 行にしていたペインを畳んだときは、その worktree
    const folded = rows.findIndex((r) => isSelectable(r) && r.kind === "worktree" && r.paneIds.includes(at.ref!));
    if (folded >= 0) return { row: folded, ref: (rows[folded] as SelectableRow).ref };
  }
  return cursorAt(rows, moveBy(rows, Math.min(at.row, rows.length - 1), 0));
}

/** カーソルの上下に SCROLL_MARGIN 行を残して、必要なときだけスクロールする（カーソルを真ん中に固定すると、一覧のほうが動いて位置を見失う） */
const SCROLL_MARGIN = 2;
export function scrollTo(top: number, sel: number, count: number, height: number) {
  const margin = Math.min(SCROLL_MARGIN, Math.max(0, Math.floor((height - 1) / 2)));
  const wanted = Math.max(sel + margin + 1 - height, Math.min(top, sel - margin));
  return Math.max(0, Math.min(wanted, count - height));
}

export function countByStatus(tree: Tree) {
  const agents = tree.workspaces.flatMap((ws) => ws.worktrees).flatMap((wt) => wt.agents).filter((a) => a.alive && !a.resumable);
  return (["blocked", "error", "done", "working", "idle"] as const).flatMap((status) => {
    const count = agents.filter((a) => a.status === status).length;
    return count ? [{ status, count }] : [];
  });
}
