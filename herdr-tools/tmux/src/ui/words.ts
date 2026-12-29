import type { AgentNode } from "@herdr-tools/ws-core";

const WORD: Record<string, string> = { blocked: "入力待ち", error: "エラー", idle: "待機中", working: "作業中", done: "完了" };

export function statusWord(a: AgentNode) {
  if (!a.alive) return "終了";
  if (a.resumable) return "中断";
  return WORD[a.status] ?? "状態不明";
}

/** 経過時間を 1 語で（42s・3m・2h・5d） */
export function elapsed(sinceMs: number | undefined, nowMs: number) {
  if (sinceMs === undefined) return "";
  const s = Math.max(0, Math.floor((nowMs - sinceMs) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}
