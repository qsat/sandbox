import { expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BranchChangesReader } from "../src/branch-changes-reader";
import { baseToCompare, changeRows, isOpenable, moveToSection, parseStatus, type ChangeRow } from "../src/plans/branch-changes";

const labels = (rows: ChangeRow[]) => rows.map((r) => (r.kind === "heading" ? `[${r.section} ${r.count}]` : r.kind === "file" ? `${r.file.mark} ${r.file.path}` : r.kind === "commit" ? r.commit.subject : r.text));

test("git status を 1 ファイル 1 件で読み、ステージの具合を持たせる", () => {
  expect(parseStatus("MM a.ts\0R  new.ts\0old.ts\0 D gone.ts\0AM add.ts\0UU both.ts\0AA two.ts\0?? x y.ts\0")).toEqual([
    { mark: "M", path: "a.ts", staged: "partly" },
    { mark: "R", path: "new.ts", oldPath: "old.ts", staged: "yes" },
    { mark: "D", path: "gone.ts", staged: "no" },
    { mark: "A", path: "add.ts", staged: "partly" },
    { mark: "U", path: "both.ts" },
    { mark: "U", path: "two.ts" },
    { mark: "?", path: "x y.ts" },
  ]);
});

test("ベースブランチ自身にいれば、比べる相手は無い", () => {
  expect(baseToCompare("origin/main", "main")).toBeUndefined();
  expect(baseToCompare("origin/main", "feat")).toBe("origin/main");
  expect(baseToCompare("origin/main", null)).toBe("origin/main");
});

test("本物の git から読み、コミットを開くと変わったファイルが並ぶ", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "branch-changes-")));
  const git = (...args: string[]) => {
    const r = Bun.spawnSync(["git", "-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args]);
    if (r.exitCode !== 0) throw new Error(r.stderr.toString());
  };
  const put = (name: string, text: string) => writeFileSync(join(dir, name), text);
  try {
    const reader = new BranchChangesReader();
    git("init", "-q", "-b", "main");
    expect((await reader.read(dir)).commits).toEqual([]); // コミットがまだ無くても読める
    put("a.ts", "1\n");
    git("add", ".");
    git("commit", "-qm", "最初");
    expect((await reader.read(dir)).commits.map((c) => c.subject)).toEqual(["最初"]);
    git("switch", "-qc", "feat");
    put("b.ts", "1\n2\n");
    git("add", ".");
    git("commit", "-qm", "b を足す");
    put("a.ts", "1\n2\n");
    git("add", ".");
    put("a.ts", "1\n2\n3\n");
    put("c.ts", "");
    const data = await reader.read(dir);
    expect(data.base).toBe("main");
    expect(labels(changeRows(data))).toEqual(["[uncommitted 2]", "M a.ts", "? c.ts", "[commits 1]", "b を足す"]);
    expect(data.uncommitted[0]).toMatchObject({ add: 2, del: 0, staged: "partly" });

    const hash = data.commits[0]!.hash;
    expect(labels(changeRows(data, { hash })).slice(-2)).toEqual(["b を足す", "Loading…"]);
    const rows = changeRows(data, { hash, files: await reader.commitFiles(dir, hash) });
    expect(rows.at(-1)).toEqual({ kind: "file", id: `${hash}:b.ts`, source: { kind: "commit", rev: hash }, file: { mark: "A", path: "b.ts", add: 2, del: 0 } });
    expect(rows.filter(isOpenable).map((r) => (r.kind === "file" ? r.source.kind : r.kind))).toEqual(["against", "against", "commit", "commit"]);
    expect([moveToSection(rows, 1, 1), moveToSection(rows, 5, -1), moveToSection(rows, 4, 1)]).toEqual([4, 4, 4]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
