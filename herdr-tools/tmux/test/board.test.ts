import { changeRows, type BranchChanges } from "../src/plans/branch-changes";
import { describe, expect, test } from "bun:test";
import { buildTree, makeLocator, type AgentRecord, type PathInspection } from "@herdr-tools/ws-core";
import { indexTmux } from "../src/tmux-index";
import { boardRows, currentCursor, cursorAt, initialCursor, isSelectable, moveBy, moveInRow, moveToWaiting, moveToWorkspace, reselect, scrollTo, type BoardRow } from "../src/ui/board";
import { boardColors } from "../src/ui/colors";
import { commandIcon, ICON, statusGlyph } from "../src/ui/icons";
import { visibleWidth } from "../src/ui/screen";
import { renderScreen, type ChangesScreen, type Screen } from "../src/ui/view";

const A = "/g/github.com/x/a";
const B = "/g/github.com/x/b";
const infos: PathInspection[] = [A, B].map((path) => ({ path, exists: true, toplevel: path, commonDir: `${path}/.git`, branch: "main" }));
const agent = (id: string, cwd: string, status: AgentRecord["status"], more: Partial<AgentRecord> = {}): AgentRecord => ({ id, name: id, cwd, status, alive: true, parent: null, ...more });
const pane = { agentId: null, dead: false, session: "a", window: "main", current: false };

function board(agents: AgentRecord[], query = "", { expanded = false, more = [] as PathInspection[] } = {}) {
  const inspections = [...infos, ...more];
  const tree = buildTree({ agents, inspections, alwaysShow: inspections.map((i) => i.path), ghqRoot: "/g" });
  const idx = indexTmux(makeLocator(tree, inspections), {
    sessions: [{ name: "a", path: A, attached: true }],
    panes: [
      { ...pane, paneId: "%1", agentId: "t1", command: "claude" },
      { ...pane, paneId: "%2", command: "nvim", current: true },
    ],
  });
  return boardRows(tree, idx, { query, expanded });
}
const AGENTS = [agent("t1", A, "working", { title: "ログインを直す" }), agent("t2", B, "idle"), agent("t3", B, "blocked")];
const rows = board(AGENTS);
const detailed = board(AGENTS, "", { expanded: true });
const refs = (xs: BoardRow[]) => xs.map((r) => ("ref" in r ? r.ref : r.kind));

describe("行の並び", () => {
  test("worktree ごとに 1 行にし、エージェントは行の中にまとめる。worktree が 1 つなら見出しも兼ねる", () => {
    expect(refs(rows)).toEqual([A, B]);
    expect(rows[1]).toMatchObject({ repository: { workspace: { path: B } }, agents: [{ id: "t2" }, { id: "t3" }] });
  });
  test("使っていない worktree は数だけにし、詳しい表示ではエージェント・ペインと一緒に行にする", () => {
    const more = [{ path: "/g/wt/idle", exists: true, toplevel: "/g/wt/idle", commonDir: `${A}/.git`, branch: "idle" }];
    expect(refs(board(AGENTS, "", { more }))).toEqual([A, B]);
    expect(board(AGENTS, "", { more })[0]).toMatchObject({ repository: { hidden: 1 } });
    const all = board(AGENTS, "", { more, expanded: true });
    expect(refs(all)).toEqual(["workspace", A, "t1", "%2", "/g/wt/idle", B, "t2", "t3"]);
    expect(currentCursor(all)).toEqual({ row: 3, ref: "%2" });
    expect(refs(board(AGENTS, "idle", { more }))).toContain("/g/wt/idle");
  });
  test("status が変わっても並びは変わらない（カーソルの下から行が逃げない）", () => {
    const changed = board(AGENTS.map((a) => ({ ...a, status: a.id === "t2" ? ("blocked" as const) : ("working" as const) })));
    expect(refs(changed)).toEqual(refs(rows));
    expect(changed[1]).toMatchObject({ agents: [{ id: "t2" }, { id: "t3" }] });
  });
});

describe("カーソル", () => {
  test("見出しを飛ばし、端で止まる", () => {
    const many = board(AGENTS, "", { expanded: true, more: [{ path: "/g/wt/c", exists: true, toplevel: "/g/wt/c", commonDir: `${B}/.git`, branch: "c" }] });
    expect(refs(many)).toEqual([A, "t1", "%2", "workspace", B, "t2", "t3", "/g/wt/c"]);
    expect(moveBy(many, 2, 1)).toBe(4);
    expect(moveBy(many, 4, -1)).toBe(2);
    expect(moveBy(many, 0, -1)).toBe(0);
    expect(moveBy(many, 0, 99)).toBe(7);
    expect(moveBy([], 0, 1)).toBe(0);
  });
  test("行に来たら、いちばん急ぐエージェントを指す。いなければ worktree", () => {
    expect(cursorAt(rows, 1)).toEqual({ row: 1, ref: "t3" });
    expect(cursorAt(board([]), 0)).toEqual({ row: 0, ref: A });
    expect(cursorAt(board([agent("t1", A, "blocked", { alive: false }), agent("t2", A, "idle")]), 0).ref).toBe("t2");
    expect(cursorAt([], 0)).toEqual({ row: 0 });
  });
  test("行の中では、worktree 自身とエージェントの間を左右に動き、端で止まる", () => {
    expect(moveInRow(rows, { row: 1, ref: "t3" }, -1).ref).toBe("t2");
    expect(moveInRow(rows, { row: 1, ref: "t2" }, -1).ref).toBe(B);
    expect(moveInRow(rows, { row: 1, ref: B }, -1).ref).toBe(B);
    expect(moveInRow(rows, { row: 1, ref: "t3" }, 1).ref).toBe("t3");
  });
  test("リポジトリごとに動く。前へは、途中ならまず今のリポジトリの先頭", () => {
    expect(moveToWorkspace(detailed, 1, 1)).toBe(3);
    expect(moveToWorkspace(detailed, 5, -1)).toBe(3);
    expect(moveToWorkspace(detailed, 3, -1)).toBe(0);
  });
  test("待っているエージェントへ飛び、同じ行の中も順に回る。再開できるものと終わったものには止まらない", () => {
    const xs = board([agent("t1", A, "done"), agent("t2", B, "blocked", { alive: false }), agent("t3", B, "blocked"), agent("t4", B, "blocked", { programLost: true, claudeSessionId: "s" }), agent("t5", B, "error")]);
    const [t1, t3, t5] = [{ row: 0, ref: "t1" }, { row: 1, ref: "t3" }, { row: 1, ref: "t5" }];
    expect(moveToWaiting(xs, t1, 1)).toEqual(t3);
    expect(moveToWaiting(xs, t3, 1)).toEqual(t5);
    expect(moveToWaiting(xs, t5, 1)).toEqual(t1);
    expect(moveToWaiting(xs, t1, -1)).toEqual(t5);
    expect(moveToWaiting(board([]), { row: 1, ref: B }, 1)).toEqual({ row: 1, ref: B });
  });
  test("開いたときは待っているエージェント、無ければ今いるところ", () => {
    expect(initialCursor(rows)).toEqual({ row: 1, ref: "t3" });
    expect(initialCursor(board([agent("t1", A, "working")]))).toEqual({ row: 0, ref: A });
  });
  test("読み直しても、詳しい表示に切り替えても同じものを選び続け、消えていたら近くの行", () => {
    expect(reselect(rows, { row: 0, ref: "t2" })).toEqual({ row: 1, ref: "t2" });
    expect(reselect(detailed, { row: 1, ref: "t2" })).toEqual({ row: refs(detailed).indexOf("t2"), ref: "t2" });
    expect(reselect(rows, { row: 2, ref: "%2" })).toEqual({ row: 0, ref: A });
    expect(reselect(rows, { row: 9, ref: "gone" })).toEqual({ row: 1, ref: "t3" });
  });
  test("スクロールは端に近づいたときだけ動き、一覧の外へは出ない", () => {
    expect(scrollTo(0, 5, 30, 10)).toBe(0);
    expect(scrollTo(0, 8, 30, 10)).toBe(1);
    expect(scrollTo(10, 11, 30, 10)).toBe(9);
    expect(scrollTo(0, 29, 30, 10)).toBe(20);
    expect(scrollTo(5, 2, 4, 10)).toBe(0);
  });
});

describe("絞り込み", () => {
  test("語はすべてに当てはまるもの。見出しになる worktree は残るが、カーソルは止まらない", () => {
    const xs = board(AGENTS, "x/a ログイン");
    expect(refs(xs)).toEqual([A, "t1"]);
    expect(isSelectable(xs[0])).toBe(false);
    expect(moveBy(xs, 0, 0)).toBe(1);
  });
  test("状態は、表示の英語でも日本語でも絞れる", () => {
    expect(refs(board(AGENTS, "waiting"))).toEqual([B, "t3"]);
    expect(refs(board(AGENTS, "入力待ち"))).toEqual([B, "t3"]);
  });
  test("コマンド名でペインを探せる（ふだんは行にしていなくても）", () => expect(refs(board(AGENTS, "nvim"))).toEqual([A, "%2"]));
  test("当てはまるものが無ければ空", () => expect(board(AGENTS, "zzz")).toEqual([]));
});

const THEME = { background: "#000000", foreground: "#eeeeee", muted: "#999999", dim: "#666666", accent: "#0000ff", border: "#ffffff18", selected: "#ffffff17", blocked: "#ff0000", working: "#ffff00", idle: "#666666", unknown: "#666666", ansi1: "#aa0000", ansi2: "#00aa00" };

describe("画面", () => {
  const screen: Screen = { colors: boardColors(THEME), rows, at: { row: 1, ref: "t3" }, top: 0, query: "", filtering: false, focused: true, resident: true, all: false, expanded: false, help: false, loaded: true, counts: [{ status: "blocked", count: 1 }], usage: { fiveHour: { usedPercentage: 42, resetsAtEpochSec: 9000 } }, preview: ["\x1b[31m会話"], nowMs: 0 };
  const plain = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "");

  const changed: BranchChanges = { base: "origin/main", uncommitted: [{ mark: "M", path: "src/とても長いフォルダー/a.ts", add: 1200, del: 34, staged: "partly" }, { mark: "?", path: "b.ts" }], commits: [{ hash: "h1", short: "h1", author: "a", timeSec: 0, subject: "ログイン画面を直す".repeat(5) }] };
  const CHANGES: ChangesScreen = { path: A, repository: "api", branch: "feat", data: changed, rows: changeRows(changed, { hash: "h1", files: [{ mark: "D", path: "x/c.ts", del: 3 }] }), sel: 1, top: 0 };

  test("どの大きさ・状態でも、行数と幅が画面ちょうどになる（はみ出すと表示が崩れる）", () => {
    const states: Partial<Screen>[] = [{}, { expanded: true }, { help: true }, { filtering: true, query: "ログイン" }, { confirm: "とても長い質問".repeat(10) }, { message: { text: "とても長い失敗の理由".repeat(10), error: true } }, { message: { text: "済" } }, { rows: detailed, at: { row: 1, ref: "t1" } }, { rows: board(Array.from({ length: 9 }, (_, i) => agent(`t${i}`, A, "idle"))), at: { row: 0, ref: "t8" } }, { rows: [], at: { row: 0 } }, { changes: CHANGES }, { changes: CHANGES, help: true }, { pullRequest: { kind: "found", pr: { number: 123456, title: "長い題名".repeat(20), state: "changes", ci: "running" } } }, { changes: CHANGES, pullRequest: { kind: "none" } }, { changes: { ...CHANGES, data: undefined, rows: [] } }];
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
  test("1 行に、リポジトリ・ブランチ・エージェントの印を出す。持ち主で絞ったときは持ち主も出す", () => {
    expect(line({}, "▌b")).toMatch(new RegExp(`^▌b ${ICON.branch}  main +${statusGlyph("idle")} ${statusGlyph("blocked")} +$`));
    expect(line({ query: "x/", rows: board(AGENTS, "x/"), at: { row: 9 } }, "x/a")).toStartWith(` x/a ${ICON.branch}  main`);
  });
  test("使っていない worktree の数は、ブランチ名が入りきらないなら省く", () => {
    const more = (branch: string) => ["/g/wt/1", "/g/wt/2"].map((path) => ({ path, exists: true, toplevel: path, commonDir: `${A}/.git`, branch }));
    const withHidden = board([agent("t1", A, "idle")], "", { more: more("x") });
    expect(line({ rows: withHidden, at: { row: 9 } }, "main")).toContain("+2");
    const long = withHidden.map((r) => (r.kind === "worktree" ? { ...r, worktree: { ...r.worktree, branch: "a-long-branch-name", isMain: false } } : r));
    expect(renderScreen({ ...screen, rows: long, at: { row: 9 } }, { columns: 28, rows: 30 }).lines.map(plain).join("")).not.toContain("+2");
  });
  test("下の 2 行に、指しているエージェントの作業と状態を出す", () => {
    const lines = renderScreen({ ...screen, rows: board([agent("t1", A, "blocked", { title: "ログイン", message: "許可しますか" })]), at: { row: 0, ref: "t1" } }, { columns: 28, rows: 30 }).lines.map(plain);
    expect(lines.slice(-3).map((l) => l.trim())).toEqual(["ログイン", "Waiting 許可しますか", ""]);
  });
  test("その下に、worktree のプルリクエストを出す。worktree 自身を選んでいれば題名も出す", () => {
    const show = (pullRequest: Screen["pullRequest"], at: Screen["at"] = { row: 0, ref: "t1" }, columns = 28) => renderScreen({ ...screen, rows: board([agent("t1", A, "idle")]), at, pullRequest }, { columns, rows: 30 }).lines.map(plain);
    const pr = { number: 1234, title: "ログインを直す", state: "changes", ci: "failed" } as const;
    expect(show({ kind: "found", pr }).at(-1)!.trim()).toBe(`${ICON.pullRequest}  #1234 Needs fix CI ${statusGlyph("error")}`);
    expect(show({ kind: "found", pr: { ...pr, state: "merged" } }).at(-1)!.trim()).toBe(`${ICON.pullRequest}  #1234 Merged`);
    expect([show({ kind: "none" }), show({ kind: "unavailable" })].map((l) => l.at(-1)!.trim().slice(3))).toEqual(["No PR", "PR unavailable"]);
    expect(show({ kind: "found", pr }, { row: 0, ref: A }).at(-2)!.trim()).toBe("ログインを直す");
    expect(show({ kind: "found", pr }, undefined, 120).join("")).toContain("ログインを直す");
  });
  test("時間は、人を待っているエージェントの行にだけ出す。ほかは下の詳細に出す", () => {
    const show = (status: AgentRecord["status"]) => renderScreen({ ...screen, rows: board([agent("t1", A, status, { statusMs: 0 })]), at: { row: 0, ref: "t1" }, nowMs: 180_000 }, { columns: 28, rows: 30 }).lines.map(plain);
    expect(show("blocked").find((l) => l.includes("main"))).toContain("3m");
    expect(show("working").find((l) => l.includes("main"))).not.toContain("3m");
    expect(show("working").at(-2)!.trim()).toBe("Working 3m");
  });
  test("context の使用率は、残りわずかでも行には出さず、下の詳細に出す", () => {
    const lines = renderScreen({ ...screen, rows: board([agent("t1", A, "working", { contextUsedPercentage: 91 })]), at: { row: 0, ref: "t1" } }, { columns: 28, rows: 30 }).lines.map(plain);
    expect(lines.find((l) => l.includes("main"))).not.toContain("%");
    expect(lines.at(-2)).toContain("91%");
  });
  test("背景を敷くのは選んでいる行だけ。今いる行は左端の線で示す", () => {
    const { lines } = renderScreen({ ...screen, counts: [] }, { columns: 28, rows: 30 });
    expect(lines.filter((l) => l.includes(screen.colors.bg.selected)).map((l) => plain(l).slice(0, 2))).toEqual(["▌b"]);
    const current = lines.find((l) => plain(l).startsWith("▎a"))!;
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
