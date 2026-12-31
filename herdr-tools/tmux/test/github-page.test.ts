import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GitCli } from "@herdr-tools/ws-core";
import { GithubPage } from "../src/github-page";
import { parsePullRequest } from "../src/plans/pull-request";

let dir: string;
let page: GithubPage;
const git = (...args: string[]) => {
  const r = Bun.spawnSync(["git", "-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args]);
  if (r.exitCode !== 0) throw new Error(r.stderr.toString());
  return r.stdout.toString().trim();
};
const calls = () => (existsSync(join(dir, "calls")) ? readFileSync(join(dir, "calls"), "utf8").trim().split("\n") : []);
/** gh pr view の答え（空なら PR がある） */
const prError = (text: string) => writeFileSync(join(dir, "pr-error"), text);

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "github-page-"));
  const gh = join(dir, "gh");
  writeFileSync(gh, `#!/bin/sh\necho "$@" >> calls\n[ "$1" = pr ] && [ -s pr-error ] && { cat pr-error >&2; exit 1; }\n[ "$3" = --json ] && cat pr-json\nexit 0\n`);
  chmodSync(gh, 0o755);
  page = new GithubPage(new GitCli(), gh);
  git("init", "-q", "-b", "main");
  git("commit", "-q", "--allow-empty", "-m", "i");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
});
beforeEach(() => {
  rmSync(join(dir, "calls"), { force: true });
  prError("");
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

test("既定のブランチでは、PR を探さずリポジトリを開く", async () => {
  expect(await page.openWorktree(dir)).toBe("Opened repository");
  expect(calls()).toEqual(["browse"]);
});

test("PR、無ければブランチ、未 push ならリポジトリの順に開く", async () => {
  git("switch", "-qc", "feat/a");
  git("commit", "-q", "--allow-empty", "-m", "a");
  expect(await page.openWorktree(dir)).toBe("Opened PR");
  prError('no pull requests found for branch "feat/a"');
  expect(await page.openWorktree(dir)).toBe("Opened repository (no PR, not pushed)");
  git("update-ref", "refs/remotes/origin/feat/a", "HEAD");
  expect(await page.openWorktree(dir)).toBe("Opened branch (no PR)");
  prError("HTTP 401");
  expect(await page.openWorktree(dir)).toBe("Opened branch (PR lookup failed)");
  expect(calls()).toEqual(["pr view --web", "pr view --web", "browse", "pr view --web", "browse --branch feat/a", "pr view --web", "browse --branch feat/a"]);
});

test("push していないコミットは、404 のページを開かずに断る", async () => {
  const pushed = git("rev-parse", "HEAD");
  expect(await page.openCommit(dir, pushed)).toBe("Opened commit");
  git("commit", "-q", "--allow-empty", "-m", "b");
  await expect(page.openCommit(dir, git("rev-parse", "HEAD"))).rejects.toThrow("not pushed");
  expect(calls()).toEqual([`browse ${pushed}`]);
});

test("プルリクエストを調べる。既定のブランチでは問い合わせない", async () => {
  writeFileSync(join(dir, "pr-json"), '{"number":7,"title":"t","state":"OPEN","isDraft":false,"reviewDecision":"","statusCheckRollup":[]}');
  expect(await page.pullRequest(dir)).toEqual({ kind: "found", pr: { number: 7, title: "t", state: "open", ci: undefined } });
  prError('no pull requests found for branch "feat/a"');
  expect(await page.pullRequest(dir)).toEqual({ kind: "none" });
  prError("HTTP 401");
  expect(await page.pullRequest(dir)).toEqual({ kind: "unavailable" });
  rmSync(join(dir, "calls"));
  git("switch", "-q", "main");
  expect(await page.pullRequest(dir)).toBeUndefined();
  expect(calls()).toEqual([]);
});

test("一覧で選んだプルリクエストを開く。gh の失敗は、理由の 1 行目を伝える", async () => {
  prError("");
  expect(await page.openPullRequest(dir, 12)).toBe("Opened PR #12");
  expect(calls()).toEqual(["pr view 12 --web"]);
  prError("not logged in\nhint");
  await expect(page.openPullRequest(dir, 12)).rejects.toThrow("gh pr view: not logged in");
  await expect(page.pullRequests(dir, false)).rejects.toThrow("gh pr list: not logged in");
});

test("gh の答えから、いま何を待っているかと CI の結果を読む", () => {
  const of = (v: object) => parsePullRequest(JSON.stringify({ number: 1, title: "t", state: "OPEN", isDraft: false, reviewDecision: "", ...v }));
  const states = [{ state: "MERGED", reviewDecision: "APPROVED" }, { state: "CLOSED" }, { isDraft: true }, { reviewDecision: "CHANGES_REQUESTED" }, { reviewDecision: "APPROVED" }, { reviewDecision: "REVIEW_REQUIRED" }];
  expect(states.map((v) => of(v)?.state)).toEqual(["merged", "closed", "draft", "changes", "approved", "open"]);
  const ok = { status: "COMPLETED", conclusion: "SUCCESS" };
  const running = { status: "IN_PROGRESS", conclusion: "" };
  const cis = [[], [ok, { conclusion: "SKIPPED" }, { state: "SUCCESS" }], [ok, running], [{ state: "PENDING" }], [running, { conclusion: "TIMED_OUT" }], [{ state: "ERROR" }]];
  expect(cis.map((statusCheckRollup) => of({ statusCheckRollup })?.ci)).toEqual([undefined, "passed", "running", "running", "failed", "failed"]);
  expect(parsePullRequest("壊れた答え")).toBeUndefined();
});
