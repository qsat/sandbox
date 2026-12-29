import { run } from "@herdr-tools/utils/run";
import { GitCli } from "@herdr-tools/ws-core";

/** gh の応答を待つ上限。つながらないときに、一覧の操作を塞ぎ続けないため */
const GH_TIMEOUT_MS = 15_000;

/** worktree やコミットの GitHub のページを、gh でブラウザーに開く。返すのは、何を開いたか */
export class GithubPage {
  constructor(private readonly git = new GitCli(), private readonly gh = "gh") {}

  /** 今のブランチのプルリクエスト。無ければブランチ、それも push していなければリポジトリ。既定のブランチではリポジトリ */
  async openWorktree(worktree: string) {
    const branch = (await this.git.read(worktree, ["symbolic-ref", "--quiet", "--short", "HEAD"])).stdout.trim();
    const defaultBranch = (await this.git.read(worktree, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"])).stdout.trim().replace(/^origin\//, "") || "main";
    if (!branch || branch === defaultBranch) {
      await this.browse(worktree, []);
      return "リポジトリを開きました";
    }
    // 引数にブランチを渡さない: gh に、上流のブランチ（フォークや別名）も見て探させる
    const pr = await this.run(worktree, ["pr", "view", "--web"]);
    if (pr.code === 0) return "PR を開きました";
    const why = /no pull requests found/i.test(pr.stderr) ? "PR なし" : "PR は調べられず";
    const pushed = (await this.git.read(worktree, ["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${branch}`])).code === 0;
    await this.browse(worktree, pushed ? ["--branch", branch] : []);
    return pushed ? `ブランチを開きました（${why}）` : `リポジトリを開きました（${why}・未 push）`;
  }

  async openCommit(worktree: string, hash: string) {
    const remotes = await this.git.read(worktree, ["branch", "--remotes", "--contains", hash]);
    if (!remotes.stdout.trim()) throw new Error("まだ push していないコミットです");
    await this.browse(worktree, [hash]);
    return "コミットを開きました";
  }

  private async browse(worktree: string, args: string[]) {
    const r = await this.run(worktree, ["browse", ...args]);
    if (r.code !== 0) throw new Error(`gh browse: ${r.stderr.trim().split("\n")[0] || `exit ${r.code}`}`);
  }

  private run(cwd: string, args: string[]) {
    return run(this.gh, args, { cwd, timeoutMs: GH_TIMEOUT_MS, env: { GH_PROMPT_DISABLED: "1" } });
  }
}
