import { run } from "@herdr-tools/utils/run";
import { GitCli } from "@herdr-tools/ws-core";
import { isNoPullRequest, parsePullRequest, PR_VIEW_ARGS, type PullRequestLookup } from "./plans/pull-request";
import { parsePullRequestList, prListArgs } from "./plans/pull-requests";

/** gh の応答を待つ上限。つながらないときに、一覧の操作を塞ぎ続けないため */
const GH_TIMEOUT_MS = 15_000;
/** 100 件の CI の結果を集めるのに、大きなリポジトリでは 9 秒ほどかかる */
const GH_LIST_TIMEOUT_MS = 40_000;

/** worktree やコミットの GitHub のページを gh でブラウザーに開き（返すのは何を開いたか）、プルリクエストを調べる */
export class GithubPage {
  constructor(private readonly git = new GitCli(), private readonly gh = "gh") {}

  /** 今のブランチのプルリクエスト。無ければブランチ、それも push していなければリポジトリ。既定のブランチではリポジトリ */
  async openWorktree(worktree: string) {
    const branch = await this.topicBranch(worktree);
    if (!branch) {
      await this.browse(worktree, []);
      return "Opened repository";
    }
    // 引数にブランチを渡さない: gh に、上流のブランチ（フォークや別名）も見て探させる
    const pr = await this.run(worktree, ["pr", "view", "--web"]);
    if (pr.code === 0) return "Opened PR";
    const why = isNoPullRequest(pr.stderr) ? "no PR" : "PR lookup failed";
    const pushed = (await this.git.read(worktree, ["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${branch}`])).code === 0;
    await this.browse(worktree, pushed ? ["--branch", branch] : []);
    return pushed ? `Opened branch (${why})` : `Opened repository (${why}, not pushed)`;
  }

  async openCommit(worktree: string, hash: string) {
    const remotes = await this.git.read(worktree, ["branch", "--remotes", "--contains", hash]);
    if (!remotes.stdout.trim()) throw new Error("This commit is not pushed yet");
    await this.browse(worktree, [hash]);
    return "Opened commit";
  }

  /** 今のブランチのプルリクエスト。既定のブランチと detached HEAD では undefined（プルリクエストを出すブランチではない） */
  async pullRequest(worktree: string): Promise<PullRequestLookup | undefined> {
    if (!(await this.topicBranch(worktree))) return undefined;
    const r = await this.run(worktree, PR_VIEW_ARGS);
    if (r.code !== 0) return { kind: isNoPullRequest(r.stderr) ? "none" : "unavailable" };
    const pr = parsePullRequest(r.stdout);
    return pr ? { kind: "found", pr } : { kind: "unavailable" };
  }

  /** リポジトリのプルリクエスト。all なら、マージ・クローズしたものも */
  async pullRequests(worktree: string, all: boolean) {
    const r = await this.run(worktree, prListArgs(all), GH_LIST_TIMEOUT_MS);
    if (r.code !== 0) throw new Error(`gh pr list: ${r.stderr.trim().split("\n")[0] || `exit ${r.code}`}`);
    return parsePullRequestList(r.stdout);
  }

  async openPullRequest(worktree: string, number: number) {
    const r = await this.run(worktree, ["pr", "view", String(number), "--web"]);
    if (r.code !== 0) throw new Error(`gh pr view: ${r.stderr.trim().split("\n")[0] || `exit ${r.code}`}`);
    return `Opened PR #${number}`;
  }

  /** 今のブランチ。既定のブランチと detached HEAD では undefined */
  private async topicBranch(worktree: string) {
    const [head, remoteHead] = await Promise.all(["HEAD", "refs/remotes/origin/HEAD"].map((ref) => this.git.read(worktree, ["symbolic-ref", "--quiet", "--short", ref])));
    const branch = head!.stdout.trim();
    const defaultBranch = remoteHead!.stdout.trim().replace(/^origin\//, "") || "main";
    return branch && branch !== defaultBranch ? branch : undefined;
  }

  private async browse(worktree: string, args: string[]) {
    const r = await this.run(worktree, ["browse", ...args]);
    if (r.code !== 0) throw new Error(`gh browse: ${r.stderr.trim().split("\n")[0] || `exit ${r.code}`}`);
  }

  private run(cwd: string, args: string[], timeoutMs = GH_TIMEOUT_MS) {
    return run(this.gh, args, { cwd, timeoutMs, env: { GH_PROMPT_DISABLED: "1" } });
  }
}
