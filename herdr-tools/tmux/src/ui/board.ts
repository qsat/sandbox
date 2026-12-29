import { worktreeDisplayName } from "@herdr-tools/utils/worktree-display-name";
import { attentionRank, type AgentNode, type AgentStatus, type Tree, type WorkspaceNode, type WorktreeNode } from "@herdr-tools/ws-core";
import type { TmuxIndex } from "../tmux-index";
import { statusWord } from "./words";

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

export type BoardRow =
  | { kind: "spacer" }
  | { kind: "workspace"; workspace: WorkspaceNode; waiting: number }
  | ({ kind: "worktree"; hasSession: boolean } & Selectable)
  | ({ kind: "agent"; agent: AgentNode; attached: boolean } & Selectable)
  | ({ kind: "pane"; command: string } & Selectable);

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

function rowsOfWorktree(ws: WorkspaceNode, wt: WorktreeNode, idx: TmuxIndex, words: string[]): BoardRow[] {
  const place = [ws.name, wt.branch ?? "", worktreeDisplayName(wt)];
  const matches = (...texts: string[]) => {
    const text = [...place, ...texts].join("\n").toLowerCase();
    return words.every((w) => text.includes(w));
  };
  const agents = wt.agents
    .filter((a) => matches(a.id, a.name, a.title ?? "", a.status, statusWord(a)))
    .map((agent): BoardRow => ({ kind: "agent", ref: agent.id, agent, worktree: wt, attached: idx.isAttached(agent.id), current: idx.isCurrentAgent(agent.id), headingOnly: false }));
  const panes = idx
    .otherPanesOf(wt.path)
    .filter((p) => matches(p.command))
    .map((p): BoardRow => ({ kind: "pane", ref: p.paneId, command: p.command, worktree: wt, current: p.current, headingOnly: false }));
  const itself = matches();
  if (!itself && agents.length + panes.length === 0) return [];
  return [{ kind: "worktree", ref: wt.path, worktree: wt, hasSession: !!idx.sessionOf(wt.path), current: false, headingOnly: !itself }, ...agents, ...panes];
}

export function boardRows(tree: Tree, idx: TmuxIndex, query = ""): BoardRow[] {
  const words = filterWords(query);
  const blocks = tree.workspaces.flatMap((workspace) => {
    const rows = workspace.worktrees.flatMap((wt) => rowsOfWorktree(workspace, wt, idx, words));
    if (rows.length === 0) return [];
    const waiting = workspace.worktrees.flatMap((wt) => wt.agents).filter(isWaiting).length;
    return [[{ kind: "workspace", workspace, waiting } as BoardRow, ...rows]];
  });
  return blocks.flatMap((block, i) => (i > 0 ? [{ kind: "spacer" } as BoardRow, ...block] : block));
}

export function isSelectable(r: BoardRow | undefined): r is SelectableRow {
  return !!r && r.kind !== "spacer" && r.kind !== "workspace" && !r.headingOnly;
}

function isWaitingRow(r: BoardRow) {
  return r.kind === "agent" && isWaiting(r.agent);
}

const indexesOf = (rows: BoardRow[], ok: (r: BoardRow) => boolean) => rows.flatMap((r, i) => (ok(r) ? [i] : []));

/** delta 行ぶん（選べる行だけを数えて）動く。端で止まる */
export function moveBy(rows: BoardRow[], from: number, delta: number) {
  const stops = indexesOf(rows, isSelectable);
  if (stops.length === 0) return 0;
  const at = stops.findIndex((i) => i >= from);
  const here = at < 0 ? stops.length - 1 : at;
  return stops[Math.max(0, Math.min(stops.length - 1, here + delta))]!;
}

/** 次（delta が負なら前）の待っているエージェントへ。端では反対の端へ回る。無ければ動かない */
export function moveToWaiting(rows: BoardRow[], from: number, delta: 1 | -1) {
  const stops = indexesOf(rows, isWaitingRow);
  const ahead = delta > 0 ? stops.find((i) => i > from) : stops.findLast((i) => i < from);
  return ahead ?? stops.at(delta > 0 ? 0 : -1) ?? from;
}

/** 次の workspace の先頭の行へ。前へは、今の workspace の途中ならその先頭へ、先頭なら 1 つ前の workspace へ */
export function moveToWorkspace(rows: BoardRow[], from: number, delta: 1 | -1) {
  const tops = indexesOf(rows, (r) => r.kind === "workspace").map((i) => moveBy(rows, i, 0));
  return (delta > 0 ? tops.find((i) => i > from) : tops.findLast((i) => i < from)) ?? from;
}

/** 開いたとき: いちばん急ぐ待っているエージェント → 今いる行 → 先頭 */
export function initialSelection(rows: BoardRow[]) {
  const waiting = rows.flatMap((r, i) => (r.kind === "agent" && isWaiting(r.agent) ? [{ i, rank: attentionRank(r.agent) }] : []));
  const urgent = waiting.sort((a, b) => a.rank - b.rank)[0];
  return urgent?.i ?? currentIndex(rows) ?? moveBy(rows, 0, 0);
}

export function currentIndex(rows: BoardRow[]) {
  const i = rows.findIndex((r) => isSelectable(r) && r.current);
  return i < 0 ? undefined : i;
}

/** 一覧を読み直しても同じ行を選び続ける。その行が消えていたら、同じ位置にいちばん近い行 */
export function reselect(rows: BoardRow[], selected: { ref?: string; index: number }) {
  const same = selected.ref === undefined ? -1 : rows.findIndex((r) => isSelectable(r) && r.ref === selected.ref);
  return same >= 0 ? same : moveBy(rows, Math.min(selected.index, rows.length - 1), 0);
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
