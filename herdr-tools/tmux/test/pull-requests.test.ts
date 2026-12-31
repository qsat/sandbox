import { describe, expect, test } from "bun:test";
import { parsePullRequestList, pullRequestRows } from "../src/plans/pull-requests";

const raw = (number: number, more: object = {}) => ({ number, title: `t${number}`, state: "OPEN", isDraft: false, reviewDecision: "", statusCheckRollup: [], author: { login: "alice" }, headRefName: `h${number}`, baseRefName: "main", updatedAt: `2026-01-0${number}T00:00:00Z`, isCrossRepository: false, ...more });
const parsed = (...items: object[]) => parsePullRequestList(JSON.stringify(items));

describe("gh pr list の読み取り", () => {
  test("状態・作者・ブランチ・更新日時を読む", () => {
    expect(parsed(raw(1, { isDraft: true, statusCheckRollup: [{ conclusion: "FAILURE" }] }))).toEqual([{ number: 1, title: "t1", state: "draft", ci: "failed", author: "alice", head: "h1", base: "main", updatedMs: Date.UTC(2026, 0, 1), fork: false }]);
  });
  test("作者が無くても落ちず、番号の無いものは捨てる", () => expect(parsed(raw(1, { author: null }), {}).map((p) => p.author)).toEqual([""]));
  test.each(["", "{}"])("一覧でない答え（%p）は、0 件とみなさず失敗にする", (stdout) => expect(() => parsePullRequestList(stdout)).toThrow());
});

describe("プルリクエストの並びと絞り込み", () => {
  const items = parsed(raw(1, { headRefName: "mine" }), raw(2, { title: "Fix login", author: { login: "bob" } }), raw(3), raw(4, { headRefName: "mine", isCrossRepository: true }));
  const numbers = (words: string[], branch?: string) => pullRequestRows(items, words, branch).map((p) => p.number);
  test("更新が新しい順", () => expect(numbers([])).toEqual([4, 3, 2, 1]));
  test("今のブランチのものを先頭にする。フォークの同じ名前のブランチは別のもの", () => expect(numbers([], "mine")).toEqual([1, 4, 3, 2]));
  test.each([
    ["番号", ["#2"], [2]],
    ["題名と作者のすべてに当てはまる", ["login", "bob"], [2]],
    ["ブランチ", ["mine"], [4, 1]],
    ["当てはまるものが無い", ["zzz"], []],
  ])("%s で絞る", (_, words, expected) => expect(numbers(words)).toEqual(expected));
});
