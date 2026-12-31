import { describe, expect, test } from "bun:test";
import { withoutSidebars } from "../src/current-pane";
import { decideSidebar, layoutFits, planFollow, planWidth, widthIn, type ClientView, type SidebarPane } from "../src/plans/sidebar";

const side = (more: Partial<SidebarPane> = {}): SidebarPane => ({ paneId: "%9", windowId: "@1", focused: false, baseWidth: 42, width: 42, left: 0, height: 50, windowWidth: 200, windowHeight: 50, windowPanes: 2, ...more });

describe("ws sidebar を押したとき", () => {
  test("無ければ開き、今のウィンドウにあれば移り、もうそこにいれば戻る", () => {
    expect(decideSidebar([], "@1", ["@1"]).kind).toBe("open");
    expect(decideSidebar([side()], "@1", ["@1"]).kind).toBe("focus");
    expect(decideSidebar([side({ focused: true })], "@1", ["@1"]).kind).toBe("back");
  });
  test("見えていないウィンドウにあれば持ってくる。ほかのクライアントが見ているものは取り上げない", () => {
    expect(decideSidebar([side()], "@2", ["@2"]).kind).toBe("bring");
    expect(decideSidebar([side()], "@2", ["@1", "@2"]).kind).toBe("open");
  });
});

describe("クライアントを追いかける", () => {
  const at = (name: string, windowId: string, more: Partial<ClientView> = {}): ClientView => ({ name, windowId, activity: 0, zoomed: false, ...more });
  test("付いているクライアントが別のウィンドウへ移ったら、ほかの人がここを見ていてもついていく", () => {
    expect(planFollow("%9", [side()], [at("a", "@2"), at("b", "@1")], "a")).toEqual({ client: "a", move: { kind: "dock", windowId: "@2" } });
    expect(planFollow("%9", [side()], [at("a", "@1"), at("b", "@2")], "a").move.kind).toBe("stay");
  });
  test("つなぎ直して名前が変わったら、サイドバーの無いクライアントに付き直す", () => {
    const other = side({ paneId: "%8", windowId: "@3" });
    expect(planFollow("%9", [side(), other], [at("b", "@3", { activity: 9 }), at("c", "@2", { activity: 5 })], "a")).toEqual({ client: "c", move: { kind: "dock", windowId: "@2" } });
    expect(planFollow("%9", [side()], [], "a")).toEqual({ client: "a", move: { kind: "stay" } });
  });
  test("ズーム中のウィンドウと、もうサイドバーがあるウィンドウには入らない", () => {
    expect(planFollow("%9", [side()], [at("a", "@2", { zoomed: true })], "a").move.kind).toBe("stay");
    expect(planFollow("%9", [side(), side({ paneId: "%8", windowId: "@2" })], [at("a", "@2")], "a").move.kind).toBe("stay");
  });
  test("サイドバーだけが残ったウィンドウからは出る", () => {
    expect(planFollow("%9", [side({ windowPanes: 1 })], [at("a", "@1")], "a").move.kind).toBe("leaveEmptyWindow");
  });
});

describe("幅", () => {
  test("端末の大きさが変わって崩れた幅は戻す", () => {
    expect(planWidth(side({ width: 1, windowWidth: 90 }), 200)).toEqual({ kind: "restore", width: 42 });
    expect(planWidth(side({ width: 12, windowWidth: 60 }), 200)).toEqual({ kind: "restore", width: 30 });
  });
  test("端末が同じ大きさなら、手で変えた幅として覚える", () => {
    expect(planWidth(side({ width: 60 }), 200)).toEqual({ kind: "remember", width: 60 });
  });
  test("そのままなら何もしない。tiled で組み込まれている間・並べ直しで外している間の幅は覚えない", () => {
    expect(planWidth(side(), 200)).toBeUndefined();
    expect(planWidth(side({ width: 100, height: 24 }), 200)).toBeUndefined();
    expect(planWidth(side({ width: 200 }), 200)).toBeUndefined();
  });
  test("ウィンドウの半分まで", () => expect([widthIn(200, 42), widthIn(60, 42)]).toEqual([42, 30]));
});

test.each([
  ["同じ大きさなら戻せる", "aa9d,200x50,0,0,1", true],
  ["ウィンドウの幅が変わったら戻せない", "aa9d,98x50,0,0,1", false],
  ["ウィンドウの高さが変わったら戻せない", "aa9d,200x40,0,0,1", false],
  ["並びを保存していなければ戻せない", "", false],
])("サイドバーを置く前の並び: %s", (_name, layout, fits) => {
  expect(layoutFits(layout, side())).toBe(fits);
});

test("サイドバーはペインに数えず、そこにいる間は直前のペインを今いるペインとみなす", () => {
  const line = { agentId: null, dead: false, session: "a", window: "w", command: "zsh", windowId: "@1", windowActive: true, active: false, last: false, sidebar: false };
  const panes = withoutSidebars([{ ...line, paneId: "%1" }, { ...line, paneId: "%2", last: true }, { ...line, paneId: "%9", active: true, sidebar: true }, { ...line, paneId: "%3", windowId: "@2", windowActive: false, last: true }]);
  expect(panes.map((p) => [p.paneId, p.active])).toEqual([["%1", false], ["%2", true], ["%3", false]]);
});
