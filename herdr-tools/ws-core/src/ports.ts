import type { AgentRecord } from "./domain/agent";
import type { PathInspection } from "./domain/tree";
import type { ClaudeUsage } from "./domain/usage";

export interface AgentStartSpec {
  workspace: string;
  worktree: string;
  repo: string;
  branch: string | null;
  command: string[];
  promptColorTheme?: string;
}

export interface AgentRuntime {
  list(): Promise<AgentRecord[]>;
  get(id: string): Promise<AgentRecord | undefined>;
  start(spec: AgentStartSpec): Promise<{ id: string; name: string }>;
  recordClaudeSession(id: string, claudeSessionId: string): Promise<void>;
  recordContextUsage(id: string, usedPercentage: number): Promise<void>;
  type(id: string, text: string): Promise<void>;
  stop(id: string): Promise<void>;
  remove(id: string): Promise<void>;
  agentIdOfCurrentProcess(env: Record<string, string | undefined>): string | undefined;
  agentIdOfProcess(pid: number): Promise<string | undefined>;
  attachCommand(id: string): string;
  subscribe(onChange: () => void): () => void;
}

export interface WorkspaceSource {
  root(): Promise<string>;
  entries(root: string): Promise<string[]>;
  inspect(paths: string[]): Promise<PathInspection[]>;
  worktrees(repo: string): Promise<string[]>;
}

/** エージェントの Claude Code のセッションに付いたタイトル（何の作業かの要約）を読む */
export interface SessionTitles {
  titleOf(cwd: string, claudeSessionId: string): Promise<string | undefined>;
}

/** 会話を表示している端末を探す。バックグラウンドの会話は、起動元の端末の環境変数を持ったまま、別の端末に表示される */
export interface SessionScreens {
  /** current は、会話のプロセスがいる端末。数は、代わりに表示しているプロセスの pid。hidden は、どこにも出ていない */
  screenOf(sessionId: string, env: Record<string, string | undefined>): Promise<"current" | "hidden" | number>;
}

/** エージェントごとの、プロンプトの枠の線の色だけを変えた Claude Code のテーマ。書き換えると、起動中のセッションに反映される */
export interface PromptColorThemes {
  create(color: string): Promise<string>;
  recolor(theme: string, color: string): Promise<void>;
}

export interface UsageStore {
  read(): Promise<ClaudeUsage | undefined>;
  write(usage: ClaudeUsage): Promise<void>;
}
