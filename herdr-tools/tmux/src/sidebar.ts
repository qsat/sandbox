import { decideSidebar, isDocked, planWidth, SIDEBAR_WIDTH, type SidebarPane } from "./plans/sidebar";
import type { TmuxServer } from "./tmux-server";

/** サイドバーのペインを、開く・今いるウィンドウへ持ってくる・閉じる */
export class Sidebar {
  constructor(private readonly tmux: TmuxServer) {}

  async toggle(opts: { paneId: string; command: string[]; width?: number }) {
    const windowId = await this.tmux.windowOf(opts.paneId);
    if (!windowId) throw new Error(`ペインがありません: ${opts.paneId}`);
    const move = decideSidebar(await this.tmux.sidebars(), windowId, await this.tmux.shownWindows());
    switch (move.kind) {
      case "back":
        await this.tmux.focusLastPane(windowId);
        break;
      case "open":
        await this.tmux.openSidebar(windowId, opts.command, opts.width ?? SIDEBAR_WIDTH);
        break;
      case "focus":
      case "bring":
        await this.dock(move.sidebar, windowId);
        await this.tmux.focusPane(move.sidebar.paneId);
    }
    return move.kind;
  }

  /** クライアントが今見ているウィンドウにあるサイドバー */
  async shownTo(client: string) {
    const windowId = await this.tmux.windowShownBy(client);
    return windowId ? (await this.tmux.sidebars()).find((s) => s.windowId === windowId) : undefined;
  }

  /** 移動したクライアントについていく。移った先ではサイドバーではなく本体のペインにフォーカスを置く */
  async follow(sidebar: SidebarPane, client: string) {
    const windowId = await this.tmux.windowShownBy(client);
    // 会話ペインを開いたときの並べ直しで、位置や幅が変わっていることがあるので読み直す
    const now = (await this.tmux.sidebars()).find((s) => s.paneId === sidebar.paneId);
    if (!windowId || !now) return;
    await this.dock(now, windowId);
    const after = (await this.tmux.sidebars()).find((s) => s.paneId === sidebar.paneId);
    if (after?.focused) await this.tmux.focusLastPane(windowId);
  }

  async close(paneId: string) {
    const sidebar = (await this.tmux.sidebars()).find((s) => s.paneId === paneId);
    if (sidebar) await this.tmux.closeSidebar(sidebar);
  }

  /** 端末の大きさが変わって崩れた幅を戻し、手で変えた幅は覚える。戻り値は、次に渡す seenWindowWidth */
  async settleWidth(paneId: string, seenWindowWidth: number | undefined) {
    const sidebar = (await this.tmux.sidebars()).find((s) => s.paneId === paneId);
    const plan = sidebar && planWidth(sidebar, seenWindowWidth);
    if (plan?.kind === "restore") await this.tmux.resizePaneWidth(paneId, plan.width);
    if (plan?.kind === "remember") await this.tmux.setSidebarWidth(paneId, plan.width);
    return sidebar?.windowWidth;
  }

  private async dock(sidebar: SidebarPane, windowId: string) {
    if (sidebar.windowId === windowId && isDocked(sidebar)) return;
    await this.tmux.dockSidebar(sidebar, windowId);
  }
}
