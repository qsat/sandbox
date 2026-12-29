import { parseNameStatus } from "@herdr-tools/utils/parse-name-status";
import { parseNumstat } from "@herdr-tools/utils/parse-numstat";
import type { HunkSource } from "./hunk";

/** ブランチの上にあるもの: ステージ済み・未ステージ・未追跡の変更と、ベースから分かれた後のコミット。読み取りと行の組み立て（I/O なし） */
export type FileSection = "staged" | "unstaged" | "untracked";

export interface ChangedFile {
  /** M・A・D・R・C・T・U（衝突）・? */
  mark: string;
  path: string;
  oldPath?: string;
  add?: number;
  del?: number;
}

export interface BranchCommit {
  hash: string;
  short: string;
  author: string;
  timeSec: number;
  subject: string;
}

export interface BranchChanges {
  files: Record<FileSection, ChangedFile[]>;
  commits: BranchCommit[];
  /** コミットを比べる相手（origin/main など）。ベースブランチ自身にいる・ベースが分からないときは無く、commits は最近の履歴 */
  base?: string;
}

export const STATUS_ARGS = ["status", "--porcelain=v1", "-z", "--untracked-files=all"];
export const NUMSTAT_ARGS = { staged: ["diff", "--cached", "--numstat", "-z", "-M"], unstaged: ["diff", "--numstat", "-z", "-M"] };
const COMMIT_LIMIT = 50;
const RECENT_LIMIT = 20;

export function logArgs(base: string | undefined) {
  return ["log", "-n", String(base ? COMMIT_LIMIT : RECENT_LIMIT), "--no-color", "--format=%x1e%H%x1f%h%x1f%an%x1f%at%x1f%s", ...(base ? [`${base}..HEAD`] : []), "--"];
}

/** ベースブランチ自身にいれば undefined（ベースからの差ではなく、最近の履歴を出す） */
export function baseToCompare(baseRef: string | undefined, branch: string | null) {
  return baseRef && baseRef.replace(/^origin\//, "") !== branch ? baseRef : undefined;
}

/** `git status --porcelain=v1 -z` を 3 つに分ける。ステージしたあとにさらに変えたファイルは、ステージ済みと未ステージの両方に出る */
export function parseStatus(stdout: string): Record<FileSection, ChangedFile[]> {
  const files: Record<FileSection, ChangedFile[]> = { staged: [], unstaged: [], untracked: [] };
  const tokens = stdout.split("\0");
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    if (token.length < 4) continue;
    const [x, y, path] = [token[0]!, token[1]!, token.slice(3)];
    // 名前の変更・コピーは「XY 新 NUL 旧 NUL」
    const oldPath = /[RC]/.test(x + y) ? tokens[++i] : undefined;
    if (x === "?") files.untracked.push({ mark: "?", path });
    else if (x === "U" || y === "U" || (x === y && /[AD]/.test(x))) files.unstaged.push({ mark: "U", path });
    else {
      if (x !== " " && x !== "!") files.staged.push({ mark: x, path, ...(/[RC]/.test(x) ? { oldPath } : {}) });
      if (y !== " " && y !== "!") files.unstaged.push({ mark: y, path, ...(/[RC]/.test(y) ? { oldPath } : {}) });
    }
  }
  return files;
}

export function withAmounts(files: ChangedFile[], numstat: string): ChangedFile[] {
  const amounts = new Map(parseNumstat(numstat).map((n) => [n.path, n]));
  return files.map((f) => {
    const n = amounts.get(f.path);
    return n && !n.binary ? { ...f, add: n.add, del: n.del } : f;
  });
}

/** コミットで変わったファイルを読む引数。マージコミットは 1 つ目の親との差（name-status と numstat は同時に指定できない） */
export function commitFilesArgs(hash: string, kind: "name-status" | "numstat") {
  return ["show", hash, "--format=", `--${kind}`, "-z", "-M", "-m", "--first-parent"];
}

export function parseCommitFiles(nameStatus: string, numstat: string): ChangedFile[] {
  return withAmounts(parseNameStatus(nameStatus).map(({ status, ...f }) => ({ mark: status, ...f })), numstat);
}

export function parseCommits(stdout: string): BranchCommit[] {
  return stdout
    .split("\x1e")
    .slice(1)
    .map((r) => {
      const [hash = "", short = "", author = "", at = "", ...subject] = r.trimEnd().split("\x1f");
      return { hash, short, author, timeSec: Number(at) || 0, subject: subject.join("\x1f") };
    });
}

export type ChangeRow =
  | { kind: "heading"; section: FileSection | "commits"; count: number; base?: string }
  /** source は、このファイルが載っている差分（hunk で開くもの） */
  | { kind: "file"; id: string; source: HunkSource; file: ChangedFile }
  | { kind: "commit"; id: string; commit: BranchCommit }
  | { kind: "note"; text: string };

/** 1 つの節・1 つのコミットに出すファイルの上限（生成物が追跡されずに大量にあるとき、コミットまで遠くならないように） */
const FILE_LIMIT = 100;

/** 開いているコミット。files は、まだ読めていなければ undefined */
export interface OpenCommit {
  hash: string;
  files?: ChangedFile[];
}

function fileRows(owner: string, source: HunkSource, files: ChangedFile[]): ChangeRow[] {
  const rest = files.length - FILE_LIMIT;
  return [...files.slice(0, FILE_LIMIT).map((file) => ({ kind: "file" as const, id: `${owner}:${file.path}`, source, file })), ...(rest > 0 ? [{ kind: "note" as const, text: `ほか ${rest} 件` }] : [])];
}

/** 変更の無い節は出さない。コミットの節は、ブランチにまだ無いことが分かるよう 0 でも出す。開いているコミットの下に、変わったファイルを並べる */
export function changeRows(c: BranchChanges, open?: OpenCommit): ChangeRow[] {
  const sections = (["staged", "unstaged", "untracked"] as const).flatMap((section): ChangeRow[] => {
    const files = c.files[section];
    if (files.length === 0) return [];
    return [{ kind: "heading", section, count: files.length }, ...fileRows(section, { kind: section === "staged" ? "staged" : "worktree" }, files)];
  });
  const commits = c.commits.flatMap((commit): ChangeRow[] => {
    const row = { kind: "commit" as const, id: commit.hash, commit };
    if (open?.hash !== commit.hash) return [row];
    const files = open.files ?? [];
    return [row, ...(files.length > 0 ? fileRows(commit.hash, { kind: "commit", rev: commit.hash }, files) : [{ kind: "note" as const, text: open.files ? "変更されたファイルはありません" : "読み込み中…" }])];
  });
  return [...sections, { kind: "heading", section: "commits", count: c.commits.length, base: c.base }, ...commits];
}

export type OpenableChange = Extract<ChangeRow, { id: string }>;

export function isOpenable(r: ChangeRow | undefined): r is OpenableChange {
  return r?.kind === "file" || r?.kind === "commit";
}

/** 次・前の節の先頭の行。前へは、途中ならまず今の節の先頭 */
export function moveToSection(rows: ChangeRow[], from: number, delta: 1 | -1) {
  const tops = rows.flatMap((r, i) => (r.kind === "heading" && isOpenable(rows[i + 1]) ? [i + 1] : []));
  return (delta > 0 ? tops.find((i) => i > from) : tops.findLast((i) => i < from)) ?? from;
}
