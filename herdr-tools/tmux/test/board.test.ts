import { describe, expect, test } from "bun:test";
import { buildTree, makeLocator, type AgentRecord, type PathInspection } from "@herdr-tools/ws-core";
import { indexTmux } from "../src/tmux-index";
import { boardRows, currentIndex, initialSelection, isSelectable, moveBy, moveToWaiting, moveToWorkspace, reselect, scrollTo, type BoardRow } from "../src/ui/board";
import { visibleWidth } from "../src/ui/screen";
import { renderScreen, type Screen } from "../src/ui/view";

const A = "/g/github.com/x/a";
const B = "/g/github.com/x/b";
const infos: PathInspection[] = [A, B].map((path) => ({ path, exists: true, toplevel: path, commonDir: `${path}/.git`, branch: "main" }));
const agent = (id: string, cwd: string, status: AgentRecord["status"], more: Partial<AgentRecord> = {}): AgentRecord => ({ id, name: id, cwd, status, alive: true, parent: null, ...more });
const pane = { agentId: null, dead: false, session: "a", window: "main", current: false };

function board(agents: AgentRecord[], query = "") {
  const tree = buildTree({ agents, inspections: infos, alwaysShow: [A, B], ghqRoot: "/g" });
  const idx = indexTmux(makeLocator(tree, infos), {
    sessions: [{ name: "a", path: A, attached: true }],
    panes: [
      { ...pane, paneId: "%1", agentId: "t1", command: "claude" },
      { ...pane, paneId: "%2", command: "nvim", current: true },
    ],
  });
  return boardRows(tree, idx, query);
}
const AGENTS = [agent("t1", A, "working", { title: "ログインを直す" }), agent("t2", B, "idle"), agent("t3", B, "blocked")];
const rows = board(AGENTS);
const refs = (xs: BoardRow[]) => xs.map((r) => ("ref" in r ? r.ref : r.kind));

describe("行の並び", () => {
  test("workspace の間に空行を入れ、worktree・エージェント・ペインの順に並べる", () => {
    expect(refs(rows)).toEqual(["workspace", A, "t1", "%2", "spacer", "workspace", B, "t2", "t3"]);
  });
  test("status が変わっても並びは変わらない（カーソルの下から行が逃げない）", () => {
    expect(refs(board(AGENTS.map((a) => ({ ...a, status: a.id === "t2" ? ("blocked" as const) : ("working" as const) }))))).toEqual(refs(rows));
  });
});

describe("カーソル", () => {
  test("見出しと空行を飛ばし、端で止まる", () => {
    expect(moveBy(rows, 3, 1)).toBe(6);
    expect(moveBy(rows, 6, -1)).toBe(3);
    expect(moveBy(rows, 1, -1)).toBe(1);
    expect(moveBy(rows, 1, 99)).toBe(8);
    expect(moveBy([], 0, 1)).toBe(0);
  });
  test("workspace ごとに動く。前へは、途中ならまず今の workspace の先頭", () => {
    expect(moveToWorkspace(rows, 2, 1)).toBe(6);
    expect(moveToWorkspace(rows, 8, -1)).toBe(6);
    expect(moveToWorkspace(rows, 6, -1)).toBe(1);
  });
  test("待っているエージェントへ飛び、端で回る。再開できるものと終わったものには止まらない", () => {
    const xs = board([agent("t1", A, "done"), agent("t2", B, "blocked", { alive: false }), agent("t3", B, "blocked"), agent("t4", B, "blocked", { programLost: true, claudeSessionId: "s" })]);
    const [t1, t3] = [refs(xs).indexOf("t1"), refs(xs).indexOf("t3")];
    expect(moveToWaiting(xs, t1, 1)).toBe(t3);
    expect(moveToWaiting(xs, t3, 1)).toBe(t1);
    expect(moveToWaiting(xs, t1, -1)).toBe(t3);
    expect(moveToWaiting(board([]), 1, 1)).toBe(1);
  });
  test("開いたときは待っているエージェント、無ければ今いる行", () => {
    expect(initialSelection(rows)).toBe(8);
    expect(initialSelection(board([agent("t1", A, "working")]))).toBe(currentIndex(rows)!);
  });
  test("読み直しても同じ行を選び続け、消えていたら近くの行（先頭へ飛ばない）", () => {
    const without = board([AGENTS[0]!, AGENTS[2]!]);
    expect(reselect(without, { ref: "t3", index: 8 })).toBe(7);
    expect(reselect(without, { ref: "gone", index: 8 })).toBe(7);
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
    expect(refs(xs)).toEqual(["workspace", A, "t1"]);
    expect(isSelectable(xs[1])).toBe(false);
    expect(moveBy(xs, 0, 0)).toBe(2);
  });
  test("状態の日本語でも絞れる", () => {
    expect(refs(board(AGENTS, "入力待ち"))).toEqual(["workspace", B, "t3"]);
  });
  test("当てはまるものが無ければ空", () => expect(board(AGENTS, "zzz")).toEqual([]));
});

describe("画面", () => {
  const screen: Screen = { rows, sel: 8, top: 0, query: "", filtering: false, focused: true, resident: true, all: false, help: false, loaded: true, counts: [{ status: "blocked", count: 1 }], usage: { fiveHour: { usedPercentage: 42, resetsAtEpochSec: 9000 } }, preview: ["\x1b[31m会話"], nowMs: 0 };
  const plain = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "");

  test("どの大きさ・状態でも、行数と幅が画面ちょうどになる（はみ出すと表示が崩れる）", () => {
    const states: Partial<Screen>[] = [{}, { help: true }, { filtering: true, query: "ログイン" }, { confirm: "とても長い質問".repeat(10) }, { message: { text: "とても長い失敗の理由".repeat(10), error: true } }, { rows: [], sel: 0 }];
    for (const columns of [20, 41, 42, 99, 100, 160])
      for (const r of [8, 23, 24, 50])
        for (const st of states) {
          const { lines } = renderScreen({ ...screen, ...st }, { columns, rows: r });
          expect(lines.length).toBe(r);
          expect([...new Set(lines.map(visibleWidth))]).toEqual([columns]);
        }
  });
  test("狭ければ一覧の下に詳細、広ければ右に詳細とプレビュー", () => {
    const show = (columns: number) => renderScreen(screen, { columns, rows: 30 }).lines.map(plain).join("\n");
    expect(show(42)).toContain("入力待ち");
    expect(show(42)).not.toContain("会話");
    expect(show(160)).toContain("会話");
  });
  test("リポジトリの名前は、同じホストを省いて出す", () => {
    const lines = renderScreen(screen, { columns: 42, rows: 30 }).lines.map(plain);
    expect(lines.some((l) => /^ +x\/a +$/.test(l))).toBe(true);
  });
});
