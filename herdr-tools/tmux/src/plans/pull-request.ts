/** worktree のブランチのプルリクエストを、一覧の詳細に 1 行で出すための読み取り（I/O なし） */
export interface PullRequestSummary {
  number: number;
  title: string;
  /** いま何を待っているか。閉じたもの・下書きは、レビューの結果より優先する */
  state: "merged" | "closed" | "draft" | "changes" | "approved" | "open";
  /** checks が 1 つも無ければ undefined */
  ci?: "failed" | "running" | "passed";
}

/** none: プルリクエストが無い。unavailable: 調べられない（gh が無い、ログインしていない、GitHub のリポジトリではないなど） */
export type PullRequestLookup = { kind: "found"; pr: PullRequestSummary } | { kind: "none" | "unavailable" };

export const PR_VIEW_ARGS = ["pr", "view", "--json", "number,title,state,isDraft,reviewDecision,statusCheckRollup"];

const PASSED = new Set(["SUCCESS", "NEUTRAL", "SKIPPED"]);
const RUNNING = new Set(["", "PENDING", "EXPECTED"]);

/** CheckRun は status と conclusion、StatusContext は state を持つ。終わっていない CheckRun の conclusion は空 */
function ciOf(checks: unknown): PullRequestSummary["ci"] {
  if (!Array.isArray(checks) || checks.length === 0) return undefined;
  const results = checks.map((c) => String(c?.conclusion || c?.state || ""));
  if (results.some((r) => !PASSED.has(r) && !RUNNING.has(r))) return "failed";
  return results.some((r) => RUNNING.has(r)) ? "running" : "passed";
}

export function parsePullRequest(stdout: string): PullRequestSummary | undefined {
  let v;
  try {
    v = JSON.parse(stdout);
  } catch {
    return undefined;
  }
  return summaryOf(v);
}

/** gh の JSON の 1 件から読む。プルリクエストでなければ undefined */
export function summaryOf(v: any): PullRequestSummary | undefined {
  if (typeof v?.number !== "number") return undefined;
  const state =
    v.state === "MERGED" ? "merged"
    : v.state === "CLOSED" ? "closed"
    : v.isDraft ? "draft"
    : v.reviewDecision === "CHANGES_REQUESTED" ? "changes"
    : v.reviewDecision === "APPROVED" ? "approved"
    : "open";
  return { number: v.number, title: String(v.title ?? ""), state, ci: ciOf(v.statusCheckRollup) };
}

export function isNoPullRequest(stderr: string) {
  return /no pull requests found/i.test(stderr);
}
