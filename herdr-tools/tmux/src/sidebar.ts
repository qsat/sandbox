import { decideSidebar, isDocked, planFollow, planWidth, type SidebarPane } from "./plans/sidebar";
import { SIDEBAR_LOCK, type TmuxServer } from "./tmux-server";
import { writeStateFile } from "./write-state-file";
import { withDirLock } from "@herdr-tools/utils/with-dir-lock";

/** サイドバーのペインを、開く・今いるウィンドウへ持ってくる・閉じる */
export class Sidebar {
  constructor(private readonly tmux: TmuxServer) {}

  toggle(opts: { paneId: string; command: string[]; width: number }) {
    return withDirLock(SIDEBAR_LOCK, () => this.toggleLocked(opts));
  }

  private async toggleLocked(opts: { paneId: string; command: string[]; width: number }) {
    const windowId = await this.tmux.windowOf(opts.paneId);
    if (!windowId) throw new Error(`ペインがありません: ${opts.paneId}`);
    const move = decideSidebar(await this.tmux.sidebars(), windowId, await this.tmux.shownWindows());
    switch (move.kind) {
      case "back":
        await this.tmux.focusLastPane(windowId);
        break;
      case "open":
        await this.tmux.openSidebar(windowId, opts.command, opts.width);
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

  /** ws での移動のあと、すぐについていく。フォーカスはサイドバーではなく本体のペインに置く */
  async follow(sidebar: SidebarPane, client: string) {
    await this.keepWith(sidebar.paneId, client);
    const after = (await this.tmux.sidebars()).find((s) => s.paneId === sidebar.paneId);
    if (after?.focused && after.windowId === (await this.tmux.windowShownBy(client))) await this.tmux.focusLastPane(after.windowId);
  }

  /**
   * クライアントが見ているウィンドウに居続ける。どんな方法で移っても追いつけるよう、サイドバーの一覧が、変化のたびに自分で呼ぶ。
   * ws での移動（follow）と同時に動くので、置き直しは鍵を取って 1 つずつにする。戻り値は、次に渡す client
   */
  keepWith(paneId: string, client: string | undefined) {
    return withDirLock(SIDEBAR_LOCK, async () => {
      const plan = async () => {
        const [sidebars, clients] = await Promise.all([this.tmux.sidebars(), this.tmux.clientViews()]);
        return { sidebar: sidebars.find((s) => s.paneId === paneId), ...planFollow(paneId, sidebars, clients, client) };
      };
      let now = await plan();
      if (now.sidebar && now.move.kind === "leaveEmptyWindow") {
        // ほかにウィンドウが無ければ、サイドバーも閉じる（最後のペインが終わったときの、tmux のいつもの動き）
        if (!(await this.tmux.goToPreviousWindow(paneId))) await this.tmux.closeSidebar(now.sidebar);
        now = await plan();
      }
      if (now.sidebar && now.move.kind === "dock") await this.dock(now.sidebar, now.move.windowId);
      return now.client;
    });
  }

  async close(paneId: string) {
    const sidebar = (await this.tmux.sidebars()).find((s) => s.paneId === paneId);
    if (sidebar) await this.tmux.closeSidebar(sidebar);
  }

  /** 端末の大きさが変わって崩れた幅を戻し、手で変えた幅は、閉じたあとも使うよう widthPath に残す。戻り値は、次に渡す seenWindowWidth */
  async settleWidth(paneId: string, seenWindowWidth: number | undefined, widthPath: string) {
    const sidebar = (await this.tmux.sidebars()).find((s) => s.paneId === paneId);
    const plan = sidebar && planWidth(sidebar, seenWindowWidth);
    if (plan?.kind === "restore") await this.tmux.resizePaneWidth(paneId, plan.width);
    if (plan?.kind === "remember") {
      await this.tmux.setSidebarWidth(paneId, plan.width);
      writeStateFile(widthPath, plan.width);
    }
    return sidebar?.windowWidth;
  }

  private async dock(sidebar: SidebarPane, windowId: string) {
    if (sidebar.windowId === windowId && isDocked(sidebar)) return;
    await this.tmux.dockSidebar(sidebar, windowId);
  }
}
