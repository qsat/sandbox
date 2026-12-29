import { BASE_REF_CANDIDATES } from "@herdr-tools/utils/base-ref-candidates";
import { GitCli } from "@herdr-tools/ws-core";
import { baseToCompare, commitFilesArgs, logArgs, NUMSTAT_ARGS, parseCommitFiles, parseCommits, parseStatus, STATUS_ARGS, withAmounts, type BranchChanges } from "./plans/branch-changes";

/** worktree の変更とコミットを読む。繰り返し呼ばれるので、.git に書かず、GitHub にも問い合わせない */
export class BranchChangesReader {
  constructor(private readonly git = new GitCli()) {}

  async read(worktree: string): Promise<BranchChanges> {
    const read = (args: string[]) => this.git.read(worktree, args);
    const [status, staged, unstaged, branch, baseRef] = await Promise.all([
      read(STATUS_ARGS),
      read(NUMSTAT_ARGS.staged),
      read(NUMSTAT_ARGS.unstaged),
      read(["symbolic-ref", "--quiet", "--short", "HEAD"]),
      this.baseRef(worktree),
    ]);
    if (status.code !== 0) throw new Error(status.stderr.trim() || `git status: exit ${status.code}`);
    const files = parseStatus(status.stdout);
    const base = baseToCompare(baseRef, branch.stdout.trim() || null);
    const log = await read(logArgs(base)); // まだコミットが無ければ失敗するので、0 件とみなす
    return {
      files: { ...files, staged: withAmounts(files.staged, staged.stdout), unstaged: withAmounts(files.unstaged, unstaged.stdout) },
      commits: log.code === 0 ? parseCommits(log.stdout) : [],
      base,
    };
  }

  async commitFiles(worktree: string, hash: string) {
    const [names, amounts] = await Promise.all((["name-status", "numstat"] as const).map((kind) => this.git.read(worktree, commitFilesArgs(hash, kind))));
    if (names!.code !== 0) throw new Error(names!.stderr.trim() || `git show: exit ${names!.code}`);
    return parseCommitFiles(names!.stdout, amounts!.stdout);
  }

  private async baseRef(worktree: string) {
    for (const ref of BASE_REF_CANDIDATES) {
      const r = await this.git.read(worktree, ["rev-parse", "--verify", "--quiet", "--abbrev-ref", ref]);
      if (r.code === 0 && r.stdout.trim()) return r.stdout.trim();
    }
    return undefined;
  }
}
