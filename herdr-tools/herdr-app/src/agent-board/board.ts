import { agentTags } from "@herdr-tools/utils/agent-tags";
import { contextUsage } from "@herdr-tools/utils/context-usage";
import { agentRowLabel } from "@herdr-tools/utils/agent-row-label";
import { statusIcon } from "@herdr-tools/utils/status-icon";
import { statusLabel } from "@herdr-tools/utils/status-label";
import { worktreeDisplayName } from "@herdr-tools/utils/worktree-display-name";
import { worktreeTags } from "@herdr-tools/utils/worktree-tags";
import type { ListedTree } from "@herdr-tools/tmux/list-json";
import { sidebarItems, type LiveTerminal, type SidebarItem } from "@herdr-tools/tmux/sidebar-order";

import { moveSelection as moveSelectionIn } from "../shared/selection";
import { parseList } from "../shared/ws-list";
import { wsNewArgs } from "../shared/ws-new";

export { WS, EMPTY_LIST, parseList } from "../shared/ws-list";

export type BoardAction = "go" | "new" | "resume" | "stop" | "close";

export type { LiveTerminal };

function toRow(item: SidebarItem) {
  switch (item.kind) {
    case "workspace":
      return { kind: "workspace" as const, key: item.key, label: item.ws.name, waiting: item.waiting, collapsed: item.collapsed };
    case "worktree": {
      const wt = item.wt;
      return {
        kind: "worktree" as const,
        key: item.key,
        label: worktreeDisplayName(wt),
        tags: worktreeTags({ ...wt, branch: null }, wt.tmux.session),
        isMain: wt.isMain,
        exists: wt.exists,
        hasSession: wt.tmux.session !== null,
      };
    }
    case "agent": {
      const a = item.agent;
      return {
        kind: "agent" as const,
        key: item.key,
        label: agentRowLabel(a),
        icon: statusIcon(a.status),
        status: statusLabel(a),
        rawStatus: a.status,
        /** 今の状態になった時刻（エポックからのミリ秒）。分からなければ null */
        statusMs: a.statusMs ?? null,
        tags: agentTags(a, a.tmux.attached),
        context: contextUsage(a),
        canResume: a.resumable,
        alive: a.alive,
        worktree: item.wt.path,
        isCurrentPane: a.tmux.current,
      };
    }
    case "pane":
      return { kind: "pane" as const, key: item.key, label: item.pane.command, worktree: item.wt.path, isCurrentPane: item.pane.current };
  }
}

/** 並びは tmux の sidebarItems（ws step と共通）が決め、ここでは表示用の行に変えるだけ */
export function boardRows(listJson: ListedTree, live: LiveTerminal[], collapsed: string[]) {
  return sidebarItems(listJson, live, collapsed).map(toRow);
}

export type BoardRow = ReturnType<typeof boardRows>[number];

export function rowId(row: BoardRow) {
  return `${row.kind}:${row.key}`;
}

/** j / k で選ぶ行を動かす。workspace の見出しは選ばない */
export function moveSelection(rows: BoardRow[], current: string | null, delta: 1 | -1) {
  const selectable = rows.filter((r) => r.kind !== "workspace").map((r) => ({ id: rowId(r) }));
  return moveSelectionIn(selectable, current, delta);
}

/**
 * `ws list --json` の結果から、次に表示する一覧を決める。
 * 読めなかったとき（herdr-core に一時的につながらないなど）は前の一覧のままにして、理由だけを返す。
 * 2 秒ごとに読み直すので、1 回の失敗で一覧を空にしない（選んでいる行やスクロールの位置も保つ）
 */
export function nextList(previous: ListedTree, r: { ok: boolean; stdout: string; error: string }) {
  return { list: r.ok ? parseList(r.stdout) : previous, error: r.error };
}

export function wsArgsFor(row: BoardRow, action: BoardAction): string[] | null {
  if (row.kind === "workspace") return null;
  if (row.kind === "pane") return action === "go" ? ["go", row.key, "--from-app"] : action === "close" ? ["close", row.key] : null;
  switch (action) {
    case "go":
      return ["go", row.key, "--from-app"];
    case "new":
      return wsNewArgs(row.kind === "worktree" ? row.key : row.worktree);
    case "resume":
      return row.kind === "agent" && row.canResume ? ["resume", row.key] : null;
    case "stop":
      return row.kind === "agent" ? ["stop", row.key] : null;
    case "close":
      return row.kind === "worktree" && row.hasSession ? ["close", row.key, "--stop-agents"] : null;
  }
}

/** done になってから、アイコンを点滅させて知らせる時間（ミリ秒） */
export const DONE_NOTICE_MS = 10000;

/** エージェントの行が、done になってから DONE_NOTICE_MS 以内か。状態が変わった時刻が分からなければ false */
export function isJustDone(row: { rawStatus: string; statusMs: number | null }, nowMs: number) {
  return row.rawStatus === "done" && row.statusMs !== null && nowMs - row.statusMs < DONE_NOTICE_MS;
}

export function wsArgsForModCommand(command: string): string[] | null {
  switch (command) {
    case "next":
      return ["next", "--from-app"];
    case "prev":
      return ["next", "--prev", "--from-app"];
    default:
      return null;
  }
}

/** worktree の変更量（`ws changes --json` の値）。ベースブランチから分かれた点と作業ツリーの差の +/− 行数 */
export interface ChangeAmount {
  added: number;
  deleted: number;
}

/** 変更量を読む worktree（場所が在るものだけ。並びは ws list のまま） */
export function changeTargets(listJson: ListedTree) {
  return listJson.workspaces.flatMap((ws) => ws.worktrees.filter((wt) => wt.exists).map((wt) => wt.path));
}

/** `ws changes --json` の出力を読む。読めない値・変更が無い worktree は入れない */
export function parseChanges(stdout: string): Record<string, ChangeAmount> {
  let raw: unknown;
  try {
    raw = JSON.parse(stdout);
  } catch {
    return {};
  }
  if (!raw || typeof raw !== "object") return {};
  const out: Record<string, ChangeAmount> = {};
  for (const [path, v] of Object.entries(raw as Record<string, unknown>)) {
    const a = v as Partial<ChangeAmount> | null;
    if (!a || typeof a.added !== "number" || typeof a.deleted !== "number") continue;
    if (a.added + a.deleted > 0) out[path] = { added: a.added, deleted: a.deleted };
  }
  return out;
}

export function toggleCollapsed(collapsed: string[], key: string) {
  const s = new Set(collapsed);
  if (s.has(key)) s.delete(key);
  else s.add(key);
  return [...s];
}

const KEY_ACTIONS: Record<string, BoardAction> = { enter: "go", n: "new", "shift-r": "resume", s: "stop", x: "close" };

export function keyActionFor(rows: BoardRow[], selected: string | null, keystroke: string) {
  const action = KEY_ACTIONS[keystroke];
  const row = rows.find((r) => rowId(r) === selected);
  if (!action || !row) return null;
  const target = action === "close" && row.kind === "agent" ? rows.find((r) => r.kind === "worktree" && r.key === row.worktree) : row;
  return target && wsArgsFor(target, action) ? { action, row: target } : null;
}
