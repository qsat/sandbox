import { agentTags } from "@herdr-tools/utils/agent-tags";
import { contextUsage } from "@herdr-tools/utils/context-usage";
import { basename } from "@herdr-tools/utils/basename";
import { statusIcon } from "@herdr-tools/utils/status-icon";
import { statusLabel } from "@herdr-tools/utils/status-label";
import type { Tag } from "@herdr-tools/utils/tag";
import { worktreeTags } from "@herdr-tools/utils/worktree-tags";
import { usageSegments } from "@herdr-tools/utils/usage-segments";
import type { AgentNode, ClaudeUsage, Tree, WorktreeNode } from "@herdr-tools/ws-core";
import type { TmuxIndex } from "../tmux-index";

const ESC = "\x1b";
const STATUS_COLOR: Record<string, string> = { blocked: `${ESC}[33m`, error: `${ESC}[31m`, idle: `${ESC}[36m`, working: `${ESC}[32m`, done: `${ESC}[34m` };
const TONE: Record<Tag["tone"], string> = { strong: `${ESC}[1m`, muted: `${ESC}[2m`, danger: `${ESC}[31m` };
const GRAY = `${ESC}[90m`;
const BOLD = `${ESC}[1m`;
const RESET = `${ESC}[0m`;

function paint(color: boolean, code: string, s: string) {
  return color ? code + s + RESET : s;
}

function tagsText(tags: Tag[], color: boolean) {
  return tags.map((t) => paint(color, TONE[t.tone], t.text)).join(" ");
}

function joinParts(parts: string[], gap: string) {
  return parts.filter(Boolean).join(gap);
}

function contextTags(a: AgentNode): Tag[] {
  const ctx = contextUsage(a);
  return ctx ? [ctx] : [];
}

function agentLabel(a: AgentNode, idx: TmuxIndex, color: boolean) {
  const sc = STATUS_COLOR[a.status] ?? GRAY;
  const tags = tagsText([...contextTags(a), ...agentTags(a, idx.isAttached(a.id))], color);
  return `${paint(color, sc, statusIcon(a.status))} ${a.id.padEnd(4)} ${a.title ?? a.name}  ${paint(color, sc, statusLabel(a))}${tags ? "  " + tags : ""}`;
}

function worktreeLabel(wt: WorktreeNode, idx: TmuxIndex, color: boolean) {
  const name = basename(wt.path);
  return joinParts([wt.isMain ? paint(color, BOLD, name) : name, tagsText(worktreeTags(wt, idx.sessionOf(wt.path)), color)], " ");
}

export function usageLine(usage: ClaudeUsage, color: boolean, nowEpochSec = Math.floor(Date.now() / 1000)) {
  return tagsText(usageSegments(usage, nowEpochSec), color);
}

/** ws list の出力 */
export function renderText(tree: Tree, idx: TmuxIndex, usage: ClaudeUsage, color: boolean) {
  const rows = tree.workspaces.flatMap((ws) => [
    paint(color, BOLD, ws.name),
    ...ws.worktrees.flatMap((wt) => [
      `  ${worktreeLabel(wt, idx, color)}`,
      ...wt.agents.map((a) => `    ${agentLabel(a, idx, color)}`),
      ...idx.otherPanesOf(wt.path).map((p) => `    ${paint(color, GRAY, p.command)}`),
    ]),
  ]);
  return [usageLine(usage, color), ...rows].filter(Boolean).join("\n");
}
