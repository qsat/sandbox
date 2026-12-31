import { homedir } from "node:os";
import { ClaudeSessionScreens, ClaudeSessionTitles, ClaudeThemeFiles, GhqWorkspaceSource, GitChangeAmounts, GitCli, HcClient, HerdrRuntime, HerdrUsageStore, PrWorktrees, Worktrees, WsCore } from "@herdr-tools/ws-core";
import { HunkCli, TmuxNavigator, TmuxServer } from "@herdr-tools/tmux";

export function composeFromEnv(env: Record<string, string | undefined>, defaultClaudeArgs: string[] = []) {
  const hc = new HcClient(env.HC_BIN || undefined);
  const runtime = new HerdrRuntime(hc, { claudeSessionLabel: env.WS_SESSION_LABEL || undefined });
  const source = new GhqWorkspaceSource({ git: env.GIT_BIN || undefined, ghq: env.GHQ_BIN || undefined, ghqRoot: env.GHQ_ROOT || undefined });
  const core = new WsCore(runtime, source, { home: homedir(), claudeBin: env.WS_CLAUDE_BIN || undefined, defaultClaudeArgs, usageStore: new HerdrUsageStore(hc), sessionTitles: new ClaudeSessionTitles(homedir()), sessionScreens: new ClaudeSessionScreens(homedir()), promptColorThemes: new ClaudeThemeFiles(homedir()) });
  const tmux = new TmuxServer({ bin: env.TMUX_BIN || undefined, socketName: env.WS_TMUX_SOCKET || undefined });
  const prWorktrees = new PrWorktrees({ git: env.GIT_BIN || undefined, gh: env.GH_BIN || undefined });
  const worktrees = new Worktrees({ git: env.GIT_BIN || undefined });
  const changeAmounts = new GitChangeAmounts(new GitCli(env.GIT_BIN || undefined));
  return { core, nav: new TmuxNavigator(core, tmux, env, new HunkCli(env.HUNK_BIN || undefined)), prWorktrees, worktrees, changeAmounts };
}
