import { describe, expect, test } from "bun:test";
import { buildTree, makeLocator, type AgentRecord, type PathInspection } from "@herdr-tools/ws-core";
import { indexTmux } from "../src/tmux-index";
import { boardRows, currentIndex, initialSelection, isSelectable, moveBy, moveToWaiting, moveToWorkspace, reselect, scrollTo, type BoardRow } from "../src/ui/board";
import { commandIcon, ICON, repositoryIcon, statusGlyph } from "../src/ui/icons";
import { visibleWidth } from "../src/ui/screen";
import { renderScreen, type Screen } from "../src/ui/view";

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
const refs = (xs: BoardRow[]) => xs.map((r) => ("ref" in r ? r.ref : r.kind));

describe("行の並び", () => {
  test("worktree が 1 つなら見出しと 1 行にし、ペインは worktree の行にまとめる", () => {
    expect(refs(rows)).toEqual([A, "t1", B, "t2", "t3"]);
    expect(rows[0]).toMatchObject({ repository: { workspace: { path: A } }, commands: ["nvim"], current: true });
  });
  test("使っていない worktree は数だけにし、広げるとペインと一緒に出す", () => {
    const more = [{ path: "/g/wt/idle", exists: true, toplevel: "/g/wt/idle", commonDir: `${A}/.git`, branch: "idle" }];
    const compact = board(AGENTS, "", { more });
    expect(refs(compact)).toEqual(refs(rows));
    expect(compact[0]).toMatchObject({ repository: { hidden: 1 } });
    const all = board(AGENTS, "", { more, expanded: true });
    expect(refs(all)).toEqual(["workspace", A, "t1", "%2", "/g/wt/idle", B, "t2", "t3"]);
    expect(currentIndex(all)).toBe(3);
    expect(refs(board(AGENTS, "idle", { more }))).toContain("/g/wt/idle");
  });
  test("status が変わっても並びは変わらない（カーソルの下から行が逃げない）", () => {
    expect(refs(board(AGENTS.map((a) => ({ ...a, status: a.id === "t2" ? ("blocked" as const) : ("working" as const) }))))).toEqual(refs(rows));
  });
});

describe("カーソル", () => {
  test("見出しを飛ばし、端で止まる", () => {
    const many = board(AGENTS, "", { expanded: true, more: [{ path: "/g/wt/c", exists: true, toplevel: "/g/wt/c", commonDir: `${B}/.git`, branch: "c" }] });
    expect(refs(many)).toEqual([A, "t1", "%2", "workspace", B, "t2", "t3", "/g/wt/c"]);
    expect(moveBy(many, 2, 1)).toBe(4);
    expect(moveBy(many, 4, -1)).toBe(2);
    expect(moveBy(rows, 0, -1)).toBe(0);
    expect(moveBy(rows, 0, 99)).toBe(4);
    expect(moveBy([], 0, 1)).toBe(0);
  });
  test("workspace ごとに動く。前へは、途中ならまず今の workspace の先頭", () => {
    expect(moveToWorkspace(rows, 1, 1)).toBe(2);
    expect(moveToWorkspace(rows, 4, -1)).toBe(2);
    expect(moveToWorkspace(rows, 2, -1)).toBe(0);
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
    expect(initialSelection(rows)).toBe(4);
    expect(initialSelection(board([agent("t1", A, "working")]))).toBe(currentIndex(rows)!);
  });
  test("読み直しても同じ行を選び続け、消えていたら近くの行（先頭へ飛ばない）", () => {
    const without = board([AGENTS[0]!, AGENTS[2]!]);
    expect(reselect(without, { ref: "t3", index: 4 })).toBe(3);
    expect(reselect(without, { ref: "gone", index: 4 })).toBe(3);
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
  test("状態の日本語でも絞れる", () => {
    expect(refs(board(AGENTS, "入力待ち"))).toEqual([B, "t3"]);
  });
  test("コマンド名でペインを探せる（ふだんは行にしていなくても）", () => expect(refs(board(AGENTS, "nvim"))).toEqual([A, "%2"]));
  test("当てはまるものが無ければ空", () => expect(board(AGENTS, "zzz")).toEqual([]));
});

describe("画面", () => {
  const screen: Screen = { rows, sel: 4, top: 0, query: "", filtering: false, focused: true, resident: true, all: false, expanded: false, iconOf: () => ({ icon: ICON.git, color: 1 }), help: false, loaded: true, counts: [{ status: "blocked", count: 1 }], usage: { fiveHour: { usedPercentage: 42, resetsAtEpochSec: 9000 } }, preview: ["\x1b[31m会話"], nowMs: 0 };
  const plain = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "");

  test("どの大きさ・状態でも、行数と幅が画面ちょうどになる（はみ出すと表示が崩れる）", () => {
    const states: Partial<Screen>[] = [{}, { expanded: true }, { help: true }, { filtering: true, query: "ログイン" }, { confirm: "とても長い質問".repeat(10) }, { message: { text: "とても長い失敗の理由".repeat(10), error: true } }, { rows: [], sel: 0 }];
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
  test("リポジトリは名前だけを出し、持ち主で絞ったときは持ち主も出す", () => {
    const line = (query: string) => plain(renderScreen({ ...screen, query, sel: 1 }, { columns: 42, rows: 30 }).lines.find((l) => plain(l).includes(ICON.git))!).replace("▎", "").trim();
    expect(line("")).toMatch(new RegExp(`^${ICON.git}  a  ${ICON.branch}  main +${commandIcon("nvim")}$`));
    expect(line("x/")).toStartWith(`${ICON.git}  x/a  `);
  });
  test("リポジトリのアイコンは直下のファイルから決める。道具の設定より言語を優先", () => {
    const of = (...files: string[]) => repositoryIcon(files).icon;
    expect(of("package.json", "tsconfig.json")).toBe(of("tsconfig.json"));
    expect(of("package.json", "Dockerfile", "pom.xml")).toBe(of("build.gradle.kts"));
    expect(of("README.md")).toBe(ICON.git);
  });
  test("アイコンはどれも 1 桁で、東アジアの曖昧な幅の文字を使わない", () => {
    const icons = [...Object.values(ICON), ...["blocked", "error", "done", "working", "idle", "?"].map(statusGlyph), ...["nvim", "node", "bun", "git", "zsh"].map(commandIcon)];
    for (const icon of icons) {
      expect(visibleWidth(icon)).toBe(1);
      expect(icon).toMatch(/^[\ue000-\uf8ff]$/);
    }
  });
});
