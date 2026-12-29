import { describe, expect, test } from "bun:test";
import { buildTree, makeLocator, type AgentRecord, type PathInspection } from "@herdr-tools/ws-core";
import { indexTmux } from "../src/tmux-index";
import { renderText } from "../src/ui/rows";

const A = "/g/x/a";
const B = "/g/x/b";
const t = (id: string, cwd: string, status: AgentRecord["status"]): AgentRecord => ({ id, name: id, cwd, status, alive: true, parent: null });
const infos: PathInspection[] = [
  { path: A, exists: true, toplevel: A, commonDir: `${A}/.git`, branch: "main" },
  { path: B, exists: true, toplevel: B, commonDir: `${B}/.git`, branch: "main" },
];
const tree = buildTree({ agents: [t("t1", A, "working"), t("t2", B, "idle"), t("t3", B, "blocked")], inspections: infos, alwaysShow: [], ghqRoot: "/g" });
const idx = indexTmux(makeLocator(tree, infos), {
  sessions: [{ name: "a", path: A, attached: true }],
  panes: [{ paneId: "%1", agentId: "t1", dead: false, session: "a", window: "main", command: "claude", current: false }],
});

describe("ws list のテキスト", () => {
  test("木の順に、tmux の情報（セッション・未attach）を添えて出す", () => {
    const text = renderText(tree, idx, {}, false);
    expect(text).toContain("a [main] tmux*");
    expect(text).toMatch(/t1 +t1 +working$/m);
    expect(text).toMatch(/t2 +t2 +idle +未attach/);
    expect(text.split("\n")[0]).toBe("x/a");
  });

  test("ペインはエージェントの後ろに同じ深さで並ぶ（会話ペインと死んだペインは出ない）", () => {
    const pane = { agentId: null, dead: false, session: "a", window: "main", current: false };
    const withPanes = indexTmux(makeLocator(tree, infos), {
      sessions: [{ name: "a", path: A, attached: true }],
      panes: [
        { ...pane, paneId: "%1", agentId: "t1", command: "claude" },
        { ...pane, paneId: "%2", command: "nvim" },
        { ...pane, paneId: "%3", command: "zsh", dead: true },
      ],
    });
    const lines = renderText(tree, withPanes, {}, false).split("\n");
    expect(lines[3]).toBe("    nvim");
    expect(lines.join("\n")).not.toMatch(/claude|zsh/);
  });

  test("エージェントの行に ctx 42% を出す", () => {
    const withContext = buildTree({ agents: [{ ...t("t1", A, "working"), contextUsedPercentage: 42 }], inspections: infos, alwaysShow: [], ghqRoot: "/g" });
    expect(renderText(withContext, indexTmux(makeLocator(withContext, infos), { sessions: [], panes: [] }), {}, false)).toContain("ctx 42%");
  });
});
