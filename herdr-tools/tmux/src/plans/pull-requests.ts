import { summaryOf, type PullRequestSummary } from "./pull-request";

/** リポジトリのプルリクエストの一覧の、1 件 */
export interface PullRequestItem extends PullRequestSummary {
  /** 作者の login。削除されたアカウントなら空 */
  author: string;
  head: string;
  base: string;
  updatedMs?: number;
  /** フォークからのもの。同じ名前のブランチが手元にあっても、別のブランチ */
  fork: boolean;
}

/** これより多いと、gh が CI の結果を集めるのに 10 秒を超える */
export const PR_LIST_LIMIT = 100;

export function prListArgs(all: boolean) {
  return ["pr", "list", "--state", all ? "all" : "open", "--limit", String(PR_LIST_LIMIT), "--json", "number,title,state,isDraft,reviewDecision,statusCheckRollup,author,headRefName,baseRefName,updatedAt,isCrossRepository"];
}

export function parsePullRequestList(stdout: string): PullRequestItem[] {
  const list = JSON.parse(stdout);
  if (!Array.isArray(list)) throw new Error("gh pr list: unexpected output");
  return list.flatMap((v) => {
    const summary = summaryOf(v);
    const updatedMs = Date.parse(v?.updatedAt);
    return summary ? [{ ...summary, author: String(v.author?.login ?? ""), head: String(v.headRefName ?? ""), base: String(v.baseRefName ?? ""), updatedMs: Number.isNaN(updatedMs) ? undefined : updatedMs, fork: v.isCrossRepository === true }] : [];
  });
}

export function isOfBranch(pr: PullRequestItem, branch: string | undefined) {
  return !pr.fork && pr.head === branch;
}

/** words のすべてに当てはまるもの。branch のものを先頭に、ほかは更新が新しい順 */
export function pullRequestRows(items: PullRequestItem[], words: string[], branch: string | undefined) {
  const matches = (pr: PullRequestItem) => {
    const text = [`#${pr.number}`, pr.title, pr.author, pr.head, pr.base, pr.state].join("\n").toLowerCase();
    return words.every((w) => text.includes(w));
  };
  return items.filter(matches).sort((a, b) => Number(isOfBranch(b, branch)) - Number(isOfBranch(a, branch)) || (b.updatedMs ?? 0) - (a.updatedMs ?? 0));
}
