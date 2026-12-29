import type { AgentNode } from "@herdr-tools/ws-core";

/** 状態の表示の語と、絞り込みで打てる日本語 */
const WORDS: Record<string, [shown: string, japanese: string]> = { blocked: ["Waiting", "入力待ち"], error: ["Error", "エラー"], idle: ["Idle", "待機中"], working: ["Working", "作業中"], done: ["Done", "完了"] };

function wordsOf(a: AgentNode) {
  if (!a.alive) return ["Exited", "終了"] as const;
  if (a.resumable) return ["Interrupted", "中断"] as const;
  return WORDS[a.status] ?? (["Unknown", "状態不明"] as const);
}

export function statusWord(a: AgentNode) {
  return wordsOf(a)[0];
}

/** 絞り込みで当てる状態の語（表示の英語と、日本語） */
export function statusSearchText(a: AgentNode) {
  return wordsOf(a).join(" ");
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
