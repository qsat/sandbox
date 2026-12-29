import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GitCli } from "@herdr-tools/ws-core";
import { GithubPage } from "../src/github-page";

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
  writeFileSync(gh, `#!/bin/sh\necho "$@" >> calls\n[ "$1" = pr ] && [ -s pr-error ] && { cat pr-error >&2; exit 1; }\nexit 0\n`);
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
  expect(await page.openWorktree(dir)).toBe("リポジトリを開きました");
  expect(calls()).toEqual(["browse"]);
});

test("PR、無ければブランチ、未 push ならリポジトリの順に開く", async () => {
  git("switch", "-qc", "feat/a");
  git("commit", "-q", "--allow-empty", "-m", "a");
  expect(await page.openWorktree(dir)).toBe("PR を開きました");
  prError('no pull requests found for branch "feat/a"');
  expect(await page.openWorktree(dir)).toBe("リポジトリを開きました（PR なし・未 push）");
  git("update-ref", "refs/remotes/origin/feat/a", "HEAD");
  expect(await page.openWorktree(dir)).toBe("ブランチを開きました（PR なし）");
  prError("HTTP 401");
  expect(await page.openWorktree(dir)).toBe("ブランチを開きました（PR は調べられず）");
  expect(calls()).toEqual(["pr view --web", "pr view --web", "browse", "pr view --web", "browse --branch feat/a", "pr view --web", "browse --branch feat/a"]);
});

test("push していないコミットは、404 のページを開かずに断る", async () => {
  const pushed = git("rev-parse", "HEAD");
  expect(await page.openCommit(dir, pushed)).toBe("コミットを開きました");
  git("commit", "-q", "--allow-empty", "-m", "b");
  await expect(page.openCommit(dir, git("rev-parse", "HEAD"))).rejects.toThrow("push していない");
  expect(calls()).toEqual([`browse ${pushed}`]);
});
