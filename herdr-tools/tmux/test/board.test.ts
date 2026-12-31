import { changeRows, type BranchChanges } from "../src/plans/branch-changes";
import { describe, expect, test } from "bun:test";
import { buildTree, makeLocator, type AgentRecord, type PathInspection } from "@herdr-tools/ws-core";
import { indexTmux } from "../src/tmux-index";
import { boardRows, currentCursor, cursorAt, initialCursor, isSelectable, moveBy, moveInRow, moveToWaiting, moveToWorkspace, reselect, scrollTo, worktreeCandidates, type BoardRow } from "../src/ui/board";
import { boardColors } from "../src/ui/colors";
import { commandIcon, ICON, statusGlyph } from "../src/ui/icons";
import { visibleWidth } from "../src/ui/screen";
import type { PullRequestItem } from "../src/plans/pull-requests";
import { renderScreen, type ChangesScreen, type PullRequestsScreen, type Screen } from "../src/ui/view";

const A = "/g/github.com/x/a";
const B = "/g/github.com/x/b";
const infos: PathInspection[] = [A, B].map((path) => ({ path, exists: true, toplevel: path, commonDir: `${path}/.git`, branch: "main" }));
const agent = (id: string, cwd: string, status: AgentRecord["status"], more: Partial<AgentRecord> = {}): AgentRecord => ({ id, name: id, cwd, status, alive: true, parent: null, ...more });
const pane = { agentId: null, dead: false, session: "a", window: "main", current: false };

function candidates(query: string, more: PathInspection[] = []) {
  const inspections = [...infos, ...more];
  const tree = buildTree({ agents: [agent("t1", A, "working", { title: "ログイン" })], inspections, alwaysShow: inspections.map((i) => i.path), ghqRoot: "/g" });
  return worktreeCandidates(tree, indexTmux(makeLocator(tree, inspections), { sessions: [], panes: [] }), query);
}
function board(agents: AgentRecord[], query = "", { expanded = false, more = [] as PathInspection[], folded = [] as string[] } = {}) {
  const inspections = [...infos, ...more];
  const tree = buildTree({ agents, inspections, alwaysShow: inspections.map((i) => i.path), ghqRoot: "/g" });
  const idx = indexTmux(makeLocator(tree, inspections), {
    sessions: [{ name: "a", path: A, attached: true }],
    panes: [
      { ...pane, paneId: "%1", agentId: "t1", command: "claude" },
      { ...pane, paneId: "%2", command: "nvim", current: true },
    ],
  });
  return boardRows(tree, idx, { query, expanded, folded: new Set(folded) });
}
const AGENTS = [agent("t1", A, "working", { title: "ログインを直す" }), agent("t2", B, "idle"), agent("t3", B, "blocked")];
const rows = board(AGENTS);
const detailed = board(AGENTS, "", { expanded: true });
const refs = (xs: BoardRow[]) => xs.map((r) => ("ref" in r ? r.ref : r.kind));

describe("行の並び", () => {
  test("worktree ごとに 1 行にし、エージェントは行の中にまとめる。worktree が 1 つでも、リポジトリ名は別の行にする", () => {
    expect(refs(rows)).toEqual(["workspace", A, "workspace", B]);
    expect(rows[3]).toMatchObject({ agents: [{ id: "t2" }, { id: "t3" }] });
  });
  test("使っていない worktree は数だけにし、詳しい表示ではエージェント・ペインと一緒に行にする", () => {
    const more = [{ path: "/g/wt/idle", exists: true, toplevel: "/g/wt/idle", commonDir: `${A}/.git`, branch: "idle" }];
    expect(refs(board(AGENTS, "", { more }))).toEqual(["workspace", A, "workspace", B]);
    expect(board(AGENTS, "", { more })[0]).toMatchObject({ hidden: 1 });
    const all = board(AGENTS, "", { more, expanded: true });
    expect(refs(all)).toEqual(["workspace", A, "t1", "%2", "/g/wt/idle", "workspace", B, "t2", "t3"]);
    expect(currentCursor(all)).toEqual({ row: 3, ref: "%2" });
    expect(refs(board(AGENTS, "idle", { more }))).toContain("/g/wt/idle");
  });
  test("status が変わっても並びは変わらない（カーソルの下から行が逃げない）", () => {
    const changed = board(AGENTS.map((a) => ({ ...a, status: a.id === "t2" ? ("blocked" as const) : ("working" as const) })));
    expect(refs(changed)).toEqual(refs(rows));
    expect(changed[3]).toMatchObject({ agents: [{ id: "t2" }, { id: "t3" }] });
  });
});

describe("カーソル", () => {
  test("リポジトリ名の行にも止まり、端で止まる", () => {
    const many = board(AGENTS, "", { expanded: true, more: [{ path: "/g/wt/c", exists: true, toplevel: "/g/wt/c", commonDir: `${B}/.git`, branch: "c" }] });
    expect(refs(many)).toEqual(["workspace", A, "t1", "%2", "workspace", B, "t2", "t3", "/g/wt/c"]);
    expect(moveBy(many, 3, 1)).toBe(4);
    expect(moveBy(many, 4, 1)).toBe(5);
    expect(moveBy(many, 5, -1)).toBe(4);
    expect(moveBy(many, 0, -1)).toBe(0);
    expect(moveBy(many, 0, 99)).toBe(8);
    expect(moveBy([], 0, 1)).toBe(0);
  });
  test("行に来たら、いちばん急ぐエージェントを指す。いなければ worktree", () => {
    expect(cursorAt(rows, 3)).toEqual({ row: 3, ref: "t3" });
    expect(cursorAt(board([]), 1)).toEqual({ row: 1, ref: A });
    expect(cursorAt(board([agent("t1", A, "blocked", { alive: false }), agent("t2", A, "idle")]), 1).ref).toBe("t2");
    expect(cursorAt([], 0)).toEqual({ row: 0 });
  });
  test("行の中では、worktree 自身とエージェントの間を左右に動き、端で止まる", () => {
    expect(moveInRow(rows, { row: 3, ref: "t3" }, -1).ref).toBe("t2");
    expect(moveInRow(rows, { row: 3, ref: "t2" }, -1).ref).toBe(B);
    expect(moveInRow(rows, { row: 3, ref: B }, -1).ref).toBe(B);
    expect(moveInRow(rows, { row: 3, ref: "t3" }, 1).ref).toBe("t3");
  });
  test("リポジトリごとに動く。前へは、途中ならまず今のリポジトリ名の行", () => {
    expect(moveToWorkspace(detailed, 1, 1)).toBe(4);
    expect(moveToWorkspace(detailed, 6, -1)).toBe(4);
    expect(moveToWorkspace(detailed, 4, -1)).toBe(0);
  });
  test("待っているエージェントへ飛び、同じ行の中も順に回る。再開できるものと終わったものには止まらない", () => {
    const xs = board([agent("t1", A, "done"), agent("t2", B, "blocked", { alive: false }), agent("t3", B, "blocked"), agent("t4", B, "blocked", { programLost: true, claudeSessionId: "s" }), agent("t5", B, "error")]);
    const [t1, t3, t5] = [{ row: 1, ref: "t1" }, { row: 3, ref: "t3" }, { row: 3, ref: "t5" }];
    expect(moveToWaiting(xs, t1, 1)).toEqual(t3);
    expect(moveToWaiting(xs, t3, 1)).toEqual(t5);
    expect(moveToWaiting(xs, t5, 1)).toEqual(t1);
    expect(moveToWaiting(xs, t1, -1)).toEqual(t5);
    expect(moveToWaiting(board([]), { row: 3, ref: B }, 1)).toEqual({ row: 3, ref: B });
  });
  test("開いたときは待っているエージェント、無ければ今いるところ", () => {
    expect(initialCursor(rows)).toEqual({ row: 3, ref: "t3" });
    expect(initialCursor(board([agent("t1", A, "working")]))).toEqual({ row: 1, ref: A });
  });
  test("読み直しても、詳しい表示に切り替えても同じものを選び続け、消えていたら近くの行", () => {
    expect(reselect(rows, { row: 0, ref: "t2" })).toEqual({ row: 3, ref: "t2" });
    expect(reselect(detailed, { row: 1, ref: "t2" })).toEqual({ row: refs(detailed).indexOf("t2"), ref: "t2" });
    expect(reselect(rows, { row: 2, ref: "%2" })).toEqual({ row: 1, ref: A });
    expect(reselect(rows, { row: 9, ref: "gone" })).toEqual({ row: 3, ref: "t3" });
  });
  test("スクロールは端に近づいたときだけ動き、一覧の外へは出ない", () => {
    expect(scrollTo(0, 5, 30, 10)).toBe(0);
    expect(scrollTo(0, 8, 30, 10)).toBe(1);
    expect(scrollTo(10, 11, 30, 10)).toBe(9);
    expect(scrollTo(0, 29, 30, 10)).toBe(20);
    expect(scrollTo(5, 2, 4, 10)).toBe(0);
  });
});

describe("リポジトリを畳む", () => {
  const more = [{ path: "/g/wt/c", exists: true, toplevel: "/g/wt/c", commonDir: `${B}/.git`, branch: "c" }];
  const agents = [...AGENTS, agent("t4", "/g/wt/c", "done")];
  const open = board(agents, "", { more });
  const folded = board(agents, "", { more, folded: [B] });
  const NAME = { row: 2, ref: `workspace:${B}` };
  test("畳んだリポジトリは名前の行だけになり、ほかのリポジトリはそのまま", () => {
    expect(refs(open)).toEqual(["workspace", A, "workspace", B, "/g/wt/c"]);
    expect(refs(folded)).toEqual(["workspace", A, "workspace"]);
  });
  test("worktree が 1 つのリポジトリも畳める", () => expect(refs(board(AGENTS, "", { folded: [A] }))).toEqual(["workspace", "workspace", B]));
  test("畳んでも開いても、カーソルは名前の行に残る。中を選んでいたら名前の行へ移る", () => {
    expect(reselect(folded, NAME)).toEqual(NAME);
    expect(reselect(open, NAME)).toEqual(NAME);
    expect(reselect(folded, { row: 4, ref: "t4" })).toEqual(NAME);
  });
  test("畳んだ中に待っているエージェントがいれば、数を残し、Tab で名前の行に止まる", () => {
    expect(folded[2]).toMatchObject({ waiting: [{ id: "t3" }, { id: "t4" }] });
    expect(moveToWaiting(folded, { row: 1, ref: A }, 1)).toEqual(NAME);
  });
  test("畳んだまま開いたときも、待っているエージェントか、今いるところのある名前の行を選ぶ", () => {
    expect(initialCursor(folded)).toEqual(NAME);
    expect(initialCursor(board([agent("t1", A, "working")], "", { folded: [A] }))).toEqual({ row: 0, ref: `workspace:${A}` });
  });
  test("絞り込み中は畳まず、名前の行に止まらない（Enter で移れる）", () => {
    const xs = board(agents, "x/b", { more, folded: [B] });
    expect(refs(xs)).toEqual(["workspace", B, "t2", "t3", "/g/wt/c", "t4"]);
    expect(moveBy(xs, 0, 0)).toBe(1);
  });
});

describe("一覧に加える worktree を探す", () => {
  const more = [{ path: "/g/wt/c", exists: true, toplevel: "/g/wt/c", commonDir: `${B}/.git`, branch: "fix-c" }];
  test("打つまでは候補を出さない", () => expect(candidates("")).toEqual([]));
  test.each([
    ["リポジトリ名", "x/b", ["workspace", B, "/g/wt/c"]],
    ["ブランチ名", "fix-c", ["workspace", "/g/wt/c"]],
    ["エージェントのタイトルでは探さない", "ログイン", []],
  ])("%s", (_, query, expected) => expect(refs(candidates(query, more))).toEqual(expected));
  test("カーソルは worktree にだけ止まる", () => expect(moveBy(candidates("x/b", more), 0, 0)).toBe(1));
});

describe("絞り込み", () => {
  test("語はすべてに当てはまるもの。見出しになる worktree は残るが、カーソルは止まらない", () => {
    const xs = board(AGENTS, "x/a ログイン");
    expect(refs(xs)).toEqual(["workspace", A, "t1"]);
    expect(isSelectable(xs[1])).toBe(false);
    expect(moveBy(xs, 0, 0)).toBe(2);
  });
  test("状態は、表示の英語でも日本語でも絞れる", () => {
    expect(refs(board(AGENTS, "waiting"))).toEqual(["workspace", B, "t3"]);
    expect(refs(board(AGENTS, "入力待ち"))).toEqual(["workspace", B, "t3"]);
  });
  test("コマンド名でペインを探せる（ふだんは行にしていなくても）", () => expect(refs(board(AGENTS, "nvim"))).toEqual(["workspace", A, "%2"]));
  test("当てはまるものが無ければ空", () => expect(board(AGENTS, "zzz")).toEqual([]));
});

const THEME = { background: "#000000", foreground: "#eeeeee", muted: "#999999", dim: "#666666", accent: "#0000ff", border: "#ffffff18", selected: "#ffffff17", blocked: "#ff0000", working: "#ffff00", idle: "#666666", unknown: "#666666", ansi1: "#aa0000", ansi2: "#00aa00" };

describe("画面", () => {
  const screen: Screen = { colors: boardColors(THEME), rows, at: { row: 3, ref: "t3" }, top: 0, query: "", filtering: false, focused: true, resident: true, all: false, expanded: false, help: false, loaded: true, counts: [{ status: "blocked", count: 1 }], usage: { fiveHour: { usedPercentage: 42, resetsAtEpochSec: 9000 } }, preview: ["\x1b[31m会話"], nowMs: 0 };
  const plain = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "");

  const changed: BranchChanges = { base: "origin/main", uncommitted: [{ mark: "M", path: "src/とても長いフォルダー/a.ts", add: 1200, del: 34, staged: "partly" }, { mark: "?", path: "b.ts" }], commits: [{ hash: "h1", short: "h1", author: "a", timeSec: 0, subject: "ログイン画面を直す".repeat(5) }] };
  const CHANGES: ChangesScreen = { path: A, repository: "api", branch: "feat", data: changed, rows: changeRows(changed, { hash: "h1", files: [{ mark: "D", path: "x/c.ts", del: 3 }] }), sel: 1, top: 0 };

  const pr = (number: number, more: Partial<PullRequestItem> = {}): PullRequestItem => ({ number, title: "とても長い題名".repeat(8), state: "open", ci: "passed", author: "alice", head: "feat/login", base: "main", updatedMs: 0, fork: false, ...more });
  const items = [pr(9), pr(123456, { state: "changes", ci: "failed" }), pr(7, { state: "merged", fork: true, head: "main" })];
  const PRS: PullRequestsScreen = { workspace: A, path: A, repository: "a", branch: "main", all: false, query: "", filtering: false, items, rows: items, sel: 1, top: 0 };

  test("どの大きさ・状態でも、行数と幅が画面ちょうどになる（はみ出すと表示が崩れる）", () => {
    const states: Partial<Screen>[] = [{}, { expanded: true }, { help: true }, { filtering: true, query: "ログイン" }, ...[false, true].map((loaded) => ({ filtering: true, adding: { loaded }, rows: [], at: { row: 0 } })), { filtering: true, query: "x/a", adding: { loaded: true }, rows: candidates("x/a"), at: { row: 1, ref: A } }, { confirm: "とても長い質問".repeat(10) }, { message: { text: "とても長い失敗の理由".repeat(10), error: true } }, { message: { text: "済" } }, { rows: detailed, at: { row: 2, ref: "t1" } }, { rows: board(Array.from({ length: 9 }, (_, i) => agent(`t${i}`, A, "idle"))), at: { row: 1, ref: "t8" } }, { rows: [], at: { row: 0 } }, ...[[], [A]].map((folded) => ({ rows: board(AGENTS, "", { expanded: true, folded, more: [{ path: "/g/wt/idle", exists: true, toplevel: "/g/wt/idle", commonDir: `${A}/.git`, branch: "idle" }] }), at: { row: 0, ref: `workspace:${A}` } })), { changes: CHANGES }, { changes: CHANGES, help: true }, { pullRequest: { kind: "found", pr: { number: 123456, title: "長い題名".repeat(20), state: "changes", ci: "running" } } }, { changes: CHANGES, pullRequest: { kind: "none" } }, { changes: { ...CHANGES, data: undefined, rows: [] } }, ...[{}, { filtering: true, query: "題名" }, { items: undefined, rows: [] }, { items: [], rows: [], all: true }, { items: undefined, rows: [], error: "とても長い失敗の理由".repeat(10) }].map((more) => ({ pullRequests: { ...PRS, ...more } })), { pullRequests: PRS, help: true }];
    for (const columns of [20, 28, 42, 99, 100, 160])
      for (const r of [8, 11, 12, 50])
        for (const st of states) {
          const { lines } = renderScreen({ ...screen, ...st }, { columns, rows: r });
          expect(lines.length).toBe(r);
          expect([...new Set(lines.map(visibleWidth))]).toEqual([columns]);
        }
  });
  test("狭ければ一覧の下に詳細、広ければ右に詳細とプレビュー", () => {
    const show = (columns: number) => renderScreen(screen, { columns, rows: 30 }).lines.map(plain).join("\n");
    expect(show(42)).toContain("Waiting");
    expect(show(42)).not.toContain("会話");
    expect(show(160)).toContain("会話");
  });
  const line = (st: Partial<Screen>, text: string) => plain(renderScreen({ ...screen, ...st }, { columns: 28, rows: 30 }).lines.find((l) => plain(l).includes(text))!);
  test("リポジトリ名の下に、ブランチとエージェントの印を 1 行で出す。持ち主で絞ったときは持ち主も出す", () => {
    expect(line({}, " b ").trim()).toBe("b");
    expect(line({}, "▌")).toMatch(new RegExp(`^▌ ${ICON.branch}  main +${statusGlyph("idle")} ${statusGlyph("blocked")} +$`));
    expect(line({ query: "x/", rows: board(AGENTS, "x/"), at: { row: 9 } }, "x/a").trim()).toBe("x/a");
  });
  test("使っていない worktree の数は、リポジトリ名の行に出す", () => {
    const more = (branch: string) => ["/g/wt/1", "/g/wt/2"].map((path) => ({ path, exists: true, toplevel: path, commonDir: `${A}/.git`, branch }));
    const withHidden = board([agent("t1", A, "idle")], "", { more: more("x") });
    expect(line({ rows: withHidden, at: { row: 9 } }, " a ")).toContain("+2");
  });
  test("下の 2 行に、指しているエージェントの作業と状態を出す", () => {
    const lines = renderScreen({ ...screen, rows: board([agent("t1", A, "blocked", { title: "ログイン", message: "許可しますか" })]), at: { row: 1, ref: "t1" } }, { columns: 28, rows: 30 }).lines.map(plain);
    expect(lines.slice(-3).map((l) => l.trim())).toEqual(["ログイン", "Waiting 許可しますか", ""]);
  });
  test("その下に、worktree のプルリクエストを出す。worktree 自身を選んでいれば題名も出す", () => {
    const show = (pullRequest: Screen["pullRequest"], at: Screen["at"] = { row: 1, ref: "t1" }, columns = 28) => renderScreen({ ...screen, rows: board([agent("t1", A, "idle")]), at, pullRequest }, { columns, rows: 30 }).lines.map(plain);
    const pr = { number: 1234, title: "ログインを直す", state: "changes", ci: "failed" } as const;
    expect(show({ kind: "found", pr }).at(-1)!.trim()).toBe(`${ICON.pullRequest}  #1234 Needs fix CI ${statusGlyph("error")}`);
    expect(show({ kind: "found", pr: { ...pr, state: "merged" } }).at(-1)!.trim()).toBe(`${ICON.pullRequest}  #1234 Merged`);
    expect([show({ kind: "none" }), show({ kind: "unavailable" })].map((l) => l.at(-1)!.trim().slice(3))).toEqual(["No PR", "PR unavailable"]);
    expect(show({ kind: "found", pr }, { row: 1, ref: A }).at(-2)!.trim()).toBe("ログインを直す");
    expect(show({ kind: "found", pr }, undefined, 120).join("")).toContain("ログインを直す");
  });
  test("プルリクエストの一覧では、番号をそろえて題名と CI を並べ、選んだものの状態・作者・ブランチを下に出す", () => {
    const lines = renderScreen({ ...screen, pullRequests: { ...PRS, rows: items.map((p) => ({ ...p, title: `t${p.number}` })) }, nowMs: 180_000 }, { columns: 50, rows: 30 }).lines.map((l) => plain(l).trimEnd());
    expect(lines.slice(1, 5)).toEqual([
      expect.stringMatching(/^‹ a .+Open PRs +3$/),
      expect.stringMatching(new RegExp(`^      #9 t9 +${statusGlyph("done")}  3m$`)),
      expect.stringMatching(new RegExp(`^▌#123456 t123456 +Needs fix ${statusGlyph("error")}  3m$`)),
      expect.stringMatching(/^      #7 t7 +Merged    3m$/),
    ]);
    expect(lines.slice(-3).map((l) => l.trim())).toEqual(["t123456", `${ICON.pullRequest}  #123456 Needs fix CI ${statusGlyph("error")} alice`, "feat/login → main"]);
  });
  test("時間は、人を待っているエージェントの行にだけ出す。ほかは下の詳細に出す", () => {
    const show = (status: AgentRecord["status"]) => renderScreen({ ...screen, rows: board([agent("t1", A, status, { statusMs: 0 })]), at: { row: 1, ref: "t1" }, nowMs: 180_000 }, { columns: 28, rows: 30 }).lines.map(plain);
    expect(show("blocked").find((l) => l.includes("main"))).toContain("3m");
    expect(show("working").find((l) => l.includes("main"))).not.toContain("3m");
    expect(show("working").at(-2)!.trim()).toBe("Working 3m");
  });
  test("context の使用率は、残りわずかでも行には出さず、下の詳細に出す", () => {
    const lines = renderScreen({ ...screen, rows: board([agent("t1", A, "working", { contextUsedPercentage: 91 })]), at: { row: 1, ref: "t1" } }, { columns: 28, rows: 30 }).lines.map(plain);
    expect(lines.find((l) => l.includes("main"))).not.toContain("%");
    expect(lines.at(-2)).toContain("91%");
  });
  test("背景を敷くのは選んでいる行だけ。今いる行は左端の線で示す", () => {
    const { lines } = renderScreen({ ...screen, counts: [] }, { columns: 28, rows: 30 });
    expect(lines.filter((l) => l.includes(screen.colors.bg.selected)).map((l) => plain(l).slice(0, 2))).toEqual(["▌ "]);
    const current = lines.find((l) => plain(l).startsWith("▎ "))!;
    expect(current).not.toContain("\x1b[48;");
  });
  test("色はテーマから作り、半透明は背景に重ねた色にする", () => {
    const c = boardColors(THEME);
    expect(c.status("blocked")("x")).toBe("\x1b[1;38;2;255;0;0mx\x1b[0m");
    expect(c.bg.selected).toBe("\x1b[48;2;27;21;38m");
  });
  test("アイコンはどれも 1 桁で、東アジアの曖昧な幅の文字を使わない", () => {
    const icons = [...Object.values(ICON), ...["blocked", "error", "done", "working", "idle", "?"].map(statusGlyph), ...["nvim", "node", "bun", "git", "zsh"].map(commandIcon)];
    for (const icon of icons) {
      expect(visibleWidth(icon)).toBe(1);
      expect(icon).toMatch(/^[\ue000-\uf8ff]$/);
    }
  });
});
