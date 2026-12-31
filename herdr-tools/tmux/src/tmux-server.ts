import { homedir } from "node:os";
import { join } from "node:path";
import { withDirLock } from "@herdr-tools/utils/with-dir-lock";
import { run } from "@herdr-tools/utils/run";
import { runInteractive } from "@herdr-tools/utils/run-interactive";
import { runOk } from "@herdr-tools/utils/run-ok";
import { markCurrentPanes, withoutSidebars } from "./current-pane";
import { LAYOUT_BEFORE_SIDEBAR_OPTION, SIDEBAR_PANE_OPTION, layoutFits, widthIn, type ClientView, type SidebarPane } from "./plans/sidebar";

export const AGENT_PANE_OPTION = "@ws_agent";
/** サイドバーを置き直す間の鍵。サイドバー自身と、ほかの ws（移動・並べ直し）が同時に動かさないため */
export const SIDEBAR_LOCK = join(homedir(), ".cache/herdr-tools/sidebar.lock");

// tmux は -F の出力中のタブなどの制御文字を _ に置き換えるので、印字できる区切りを使う
const FIELD_SEPARATOR = "|@@|";
const format = (...fields: string[]) => fields.join(FIELD_SEPARATOR);
const fields = (line: string) => line.split(FIELD_SEPARATOR);
const exact = (target: string) => (target.startsWith("%") || target.startsWith("=") ? target : `=${target}`);

export class TmuxServer {
  readonly bin: string;
  private readonly socketName?: string;

  constructor(opts: { bin?: string; socketName?: string } = {}) {
    this.bin = opts.bin ?? "tmux";
    this.socketName = opts.socketName;
  }

  private argv(args: string[]) {
    return this.socketName ? ["-L", this.socketName, ...args] : args;
  }

  private exec(args: string[]) {
    return runOk(this.bin, this.argv(args));
  }

  private async linesOrNoneWhenServerIsDown(args: string[]) {
    const r = await run(this.bin, this.argv(args));
    return r.code === 0 ? r.stdout.split("\n").filter(Boolean) : [];
  }

  async facts() {
    const [sessions, panes] = await Promise.all([this.listSessions(), this.listPanes()]);
    return { sessions, panes };
  }

  async listSessions() {
    const lines = await this.linesOrNoneWhenServerIsDown(["list-sessions", "-F", format("#{session_name}", "#{session_path}", "#{session_attached}")]);
    return lines.map((l) => {
      const [name = "", path = "", attached = "0"] = fields(l);
      return { name, path, attached: Number(attached) > 0 };
    });
  }

  async listPanes() {
    const [lines, clients] = await Promise.all([
      this.linesOrNoneWhenServerIsDown(["list-panes", "-a", "-F", format("#{pane_id}", `#{${AGENT_PANE_OPTION}}`, "#{pane_dead}", "#{session_name}", "#{window_name}", "#{pane_current_command}", "#{window_active}", "#{pane_active}", "#{pane_last}", "#{window_id}", `#{${SIDEBAR_PANE_OPTION}}`)]),
      this.listClients(),
    ]);
    const panes = lines.map((l) => {
      const [paneId = "", agentId = "", dead = "0", session = "", window = "", command = "", windowActive = "0", paneActive = "0", last = "0", windowId = "", sidebar = ""] = fields(l);
      return { paneId, agentId: agentId || null, dead: dead === "1", session, window, command, windowId, windowActive: windowActive === "1", active: paneActive === "1", last: last === "1", sidebar: sidebar !== "" };
    });
    return markCurrentPanes(withoutSidebars(panes), clients);
  }

  async listClients() {
    const lines = await this.linesOrNoneWhenServerIsDown(["list-clients", "-F", format("#{client_activity}", "#{client_name}", "#{client_session}", "#{client_created}", "#{client_termname}")]);
    return lines.map((l) => {
      const [activity = "0", name = "", session = "", created = "0", termname = ""] = fields(l);
      return { activity: Number(activity), name, session, created: Number(created), termname };
    });
  }

  async callerClient(env: Record<string, string | undefined>) {
    if (!env.TMUX) return undefined;
    const r = await run(this.bin, this.argv(["display-message", "-p", "#{client_name}"]));
    return (r.code === 0 && r.stdout.trim()) || undefined;
  }

  private async read(args: string[]) {
    const r = await run(this.bin, this.argv(["display-message", "-p", ...args]));
    return (r.code === 0 && r.stdout.trim()) || undefined;
  }

  /** クライアントが今いるペイン。サイドバーにいるときは、その直前にいたペイン */
  async paneShownBy(client: string) {
    const [paneId, sidebar, windowId = ""] = await this.shownByClient(client, "#{pane_id}", `#{${SIDEBAR_PANE_OPTION}}`, "#{window_id}");
    if (!sidebar) return paneId || undefined;
    const lines = await this.linesOrNoneWhenServerIsDown(["list-panes", "-t", windowId, "-F", format("#{pane_id}", "#{pane_last}")]);
    return lines.map(fields).find(([, last]) => last === "1")?.[0];
  }

  async windowShownBy(client: string) {
    return (await this.shownByClient(client, "#{window_id}"))[0];
  }

  /** クライアントが今見ている場所の値。display-message -c は、ペインの中から呼ぶとそのペイン（TMUX_PANE）の値を答えるので使わない */
  private async shownByClient(client: string, ...formats: string[]) {
    const lines = await this.linesOrNoneWhenServerIsDown(["list-clients", "-F", format("#{client_name}", ...formats)]);
    return lines.map(fields).find(([name]) => name === client)?.slice(1) ?? [];
  }

  windowOf(paneId: string) {
    return this.read(["-t", paneId, "#{window_id}"]);
  }

  async clientViews(): Promise<ClientView[]> {
    const lines = await this.linesOrNoneWhenServerIsDown(["list-clients", "-F", format("#{client_name}", "#{window_id}", "#{client_activity}", "#{window_zoomed_flag}")]);
    return lines.map((l) => {
      const [name = "", windowId = "", activity, zoomed] = fields(l);
      return { name, windowId, activity: Number(activity), zoomed: zoomed === "1" };
    });
  }

  /** ペインのあるセッションで、直前にいたウィンドウ（無ければ 1 つ前）へ移る。ほかにウィンドウが無ければ false */
  async goToPreviousWindow(paneId: string) {
    const [session = "", windows] = fields((await this.read(["-t", paneId, format("#{session_id}", "#{session_windows}")])) ?? "");
    if (!session || Number(windows) < 2) return false;
    const last = await run(this.bin, this.argv(["last-window", "-t", `${session}:`]));
    if (last.code !== 0) await this.exec(["previous-window", "-t", `${session}:`]);
    return true;
  }

  /** window のペインのうち、サイドバーでないもの */
  private async mainPanes(windowTarget: string) {
    const lines = await this.linesOrNoneWhenServerIsDown(["list-panes", "-t", windowTarget, "-F", format("#{pane_id}", `#{${SIDEBAR_PANE_OPTION}}`)]);
    const panes = lines.map(fields);
    return { panes: panes.filter(([, sidebar]) => !sidebar).map(([id]) => id!), hasSidebar: panes.some(([, sidebar]) => sidebar) };
  }

  /** どれかのクライアントが今見ているウィンドウ */
  shownWindows() {
    return this.linesOrNoneWhenServerIsDown(["list-clients", "-F", "#{window_id}"]);
  }

  async sidebars(): Promise<SidebarPane[]> {
    const lines = await this.linesOrNoneWhenServerIsDown(["list-panes", "-a", "-F", format("#{pane_id}", `#{${SIDEBAR_PANE_OPTION}}`, "#{window_id}", "#{pane_active}", "#{pane_width}", "#{pane_left}", "#{pane_height}", "#{window_width}", "#{window_height}", "#{window_panes}")]);
    return lines.flatMap((l) => {
      const [paneId = "", base = "", windowId = "", active, width, left, height, windowWidth, windowHeight, windowPanes] = fields(l);
      if (!base) return [];
      return [{ paneId, windowId, focused: active === "1", baseWidth: Number(base), width: Number(width), left: Number(left), height: Number(height), windowWidth: Number(windowWidth), windowHeight: Number(windowHeight), windowPanes: Number(windowPanes) }];
    });
  }

  /** ウィンドウの左端に、高さいっぱいのサイドバーを開いてフォーカスを移す */
  async openSidebar(windowId: string, command: string[], width: number) {
    const windowWidth = await this.rememberLayout(windowId);
    // 開いた一覧が自分自身をペインの行に数えないよう、印は split-window と同じ呼び出しで付ける（続くコマンドの対象は、新しいペイン）
    await this.exec(["split-window", "-h", "-b", "-f", "-l", String(widthIn(windowWidth, width)), "-t", windowId, ...command, ";", "set-option", "-p", SIDEBAR_PANE_OPTION, String(width)]);
  }

  /** サイドバーを window の左端に置き直す。出ていったウィンドウは、置く前の並びに戻す */
  async dockSidebar(sidebar: SidebarPane, windowId: string) {
    const neighbor = (await this.linesOrNoneWhenServerIsDown(["list-panes", "-t", windowId, "-F", "#{pane_id}"])).find((p) => p !== sidebar.paneId);
    if (!neighbor) return;
    const moving = sidebar.windowId !== windowId;
    const windowWidth = moving ? await this.rememberLayout(windowId) : sidebar.windowWidth;
    await this.exec(["join-pane", "-h", "-b", "-f", "-d", "-l", String(widthIn(windowWidth, sidebar.baseWidth)), "-s", sidebar.paneId, "-t", neighbor]);
    if (moving) await this.restoreLayout(sidebar);
  }

  async resizePaneWidth(paneId: string, width: number) {
    await this.exec(["resize-pane", "-t", paneId, "-x", String(width)]);
  }

  async setSidebarWidth(paneId: string, width: number) {
    await this.exec(["set-option", "-p", "-t", paneId, SIDEBAR_PANE_OPTION, String(width)]);
  }

  async closeSidebar(sidebar: SidebarPane) {
    const layout = await this.layoutBeforeSidebar(sidebar);
    // サイドバーの中から呼ぶと、ペインを閉じた時点でこのプロセスも終わるので、並びを戻すところまでを 1 回の呼び出しで頼む
    await run(this.bin, this.argv(["kill-pane", "-t", sidebar.paneId, ...(layout ? [";", "select-layout", "-t", sidebar.windowId, layout] : [])]));
  }

  private async rememberLayout(windowId: string) {
    const [layout = "", width = "0"] = fields((await this.read(["-t", windowId, format("#{window_layout}", "#{window_width}")])) ?? "");
    await this.exec(["set-option", "-w", "-t", windowId, LAYOUT_BEFORE_SIDEBAR_OPTION, layout]);
    return Number(width);
  }

  /** サイドバーを置いた後にウィンドウの大きさが変わっていれば、戻せる並びは無い（空） */
  private async layoutBeforeSidebar(sidebar: SidebarPane) {
    const r = await run(this.bin, this.argv(["show-options", "-w", "-q", "-v", "-t", sidebar.windowId, LAYOUT_BEFORE_SIDEBAR_OPTION]));
    const layout = r.code === 0 ? r.stdout.trim() : "";
    return layoutFits(layout, sidebar) ? layout : "";
  }

  /** ウィンドウが無くなった・ペインの数が変わったときは戻せないので、何もしない */
  private async restoreLayout(sidebar: SidebarPane) {
    const layout = await this.layoutBeforeSidebar(sidebar);
    if (layout) await run(this.bin, this.argv(["select-layout", "-t", sidebar.windowId, layout]));
  }

  async focusPane(paneId: string) {
    await this.exec(["select-pane", "-t", paneId]);
  }

  /** ウィンドウの中で、直前にいたペインへ戻る。無ければサイドバーの右隣へ */
  async focusLastPane(windowId: string) {
    const r = await run(this.bin, this.argv(["last-pane", "-t", windowId]));
    if (r.code !== 0) await run(this.bin, this.argv(["select-pane", "-R", "-t", windowId]));
  }

  /** ペインに今出ている画面（色付き）。閉じていれば空 */
  async capture(paneId: string) {
    const r = await run(this.bin, this.argv(["capture-pane", "-e", "-p", "-t", paneId]));
    return r.code === 0 ? r.stdout : "";
  }

  /** window のペインを等分に並べる。サイドバーがあれば格子に組み込まず、いったん外して左端に置き直す */
  private tile(windowTarget: string) {
    return withDirLock(SIDEBAR_LOCK, () => this.tileLocked(windowTarget));
  }

  private async tileLocked(windowTarget: string) {
    const windowId = await this.read(["-t", windowTarget, "#{window_id}"]);
    const sidebar = (await this.sidebars()).find((s) => s.windowId === windowId);
    if (!sidebar || !windowId) return void (await this.exec(["select-layout", "-t", windowTarget, "tiled"]));
    const parked = (await this.exec(["break-pane", "-d", "-P", "-F", "#{window_id}", "-s", sidebar.paneId, "-t", windowTarget.slice(0, windowTarget.lastIndexOf(":") + 1)])).trim();
    await this.exec(["select-layout", "-t", windowTarget, "tiled"]);
    await this.dockSidebar({ ...sidebar, windowId: parked }, windowId);
  }

  async paneInfo(paneId: string) {
    const r = await run(this.bin, this.argv(["display-message", "-p", "-t", paneId, format("#{session_name}", "#{pane_current_path}")]));
    if (r.code !== 0) return undefined;
    const [session = "", currentPath = ""] = fields(r.stdout.trim());
    return { session, currentPath };
  }

  async displayMessage(message: string, client?: string) {
    await this.exec(client ? ["display-message", "-c", client, message] : ["display-message", message]);
  }

  async newSession(name: string, cwd: string) {
    await this.exec(["new-session", "-d", "-s", name, "-c", cwd]);
  }

  async hasWindow(session: string, window: string) {
    return (await this.linesOrNoneWhenServerIsDown(["list-windows", "-t", exact(session), "-F", "#{window_name}"])).includes(window);
  }

  /** window を閉じる（中のプログラムも止まる）。その window を見ていたクライアントは、同じセッションの前にいた window へ移る */
  async killWindow(session: string, window: string) {
    const target = `${exact(session)}:${window}`;
    // サイドバーがいれば道連れにしない。ひとり残ったサイドバーが、前のウィンドウへ移ってこのウィンドウを閉じる
    const { panes, hasSidebar } = await this.mainPanes(target);
    if (!hasSidebar) return void (await this.exec(["kill-window", "-t", target]));
    for (const pane of panes) await this.exec(["kill-pane", "-t", pane]);
  }

  /** window に付けたユーザーオプション（`@name`）の値。無ければ空 */
  async windowOption(session: string, window: string, name: string) {
    const r = await run(this.bin, this.argv(["show-options", "-w", "-q", "-v", "-t", `${exact(session)}:${window}`, name]));
    return r.code === 0 ? r.stdout.trim() : "";
  }

  /** window にユーザーオプション（`@name`）を付ける。value が null なら外す */
  async setWindowOption(session: string, window: string, name: string, value: string | null) {
    const target = `${exact(session)}:${window}`;
    await this.exec(value === null ? ["set-option", "-w", "-u", "-t", target, name] : ["set-option", "-w", "-t", target, name, value]);
  }

  /** tmux のグローバルな環境の値（`set-environment -g NAME ...`）。無ければ空 */
  async globalEnv(name: string) {
    const r = await run(this.bin, this.argv(["show-environment", "-g", name]));
    const line = r.code === 0 ? r.stdout.trim() : "";
    return line.startsWith(`${name}=`) ? line.slice(name.length + 1) : "";
  }

  /** session に window を作り、その中で argv を起動する（cwd が作業ディレクトリ）。出力は作ったペインの id */
  async openWindowRunning(session: string, window: string, cwd: string, argv: string[]) {
    return (await this.exec(["new-window", "-d", "-t", `${exact(session)}:`, "-n", window, "-c", cwd, "-P", "-F", "#{pane_id}", ...argv])).trim();
  }

  /** 既にある window のペインを、argv を起動し直して作り直す（中のプログラムが生きていれば止める） */
  async respawnWindowRunning(session: string, window: string, cwd: string, argv: string[]) {
    const target = `${exact(session)}:${window}`;
    const { panes, hasSidebar } = await this.mainPanes(target);
    await this.exec(["respawn-pane", "-k", "-t", hasSidebar ? (panes[0] ?? target) : target, "-c", cwd, ...argv]);
  }

  async openAgentPane(session: string, window: string, cwd: string, agentId: string, command: string) {
    const windowTarget = `${exact(session)}:${window}`;
    const paneId = (await this.hasWindow(session, window))
      ? (await this.exec(["split-window", "-d", "-t", windowTarget, "-c", cwd, "-P", "-F", "#{pane_id}", command])).trim()
      : (await this.exec(["new-window", "-d", "-t", `${exact(session)}:`, "-n", window, "-c", cwd, "-P", "-F", "#{pane_id}", command])).trim();
    await this.tile(windowTarget);
    await this.markPaneAsConversation(paneId, agentId);
    await this.selectPane(paneId);
    return paneId;
  }

  /** 既にある会話ペインを session の window へ移す。window が無ければそのペインを切り出して window を作る */
  async moveAgentPane(paneId: string, session: string, window: string) {
    const windowTarget = `${exact(session)}:${window}`;
    if (await this.hasWindow(session, window)) await this.exec(["join-pane", "-d", "-s", paneId, "-t", windowTarget]);
    else await this.exec(["break-pane", "-d", "-s", paneId, "-t", `${exact(session)}:`, "-n", window]);
    await this.tile(windowTarget);
    await this.selectPane(paneId);
  }

  async markPaneAsConversation(paneId: string, agentId: string) {
    await this.exec(["set-option", "-p", "-t", paneId, AGENT_PANE_OPTION, agentId]);
  }

  async unmarkPane(paneId: string) {
    await this.exec(["set-option", "-p", "-u", "-t", paneId, AGENT_PANE_OPTION]);
  }

  async selectPane(paneId: string) {
    await this.exec(["select-window", "-t", paneId]);
    await this.exec(["select-pane", "-t", paneId]);
  }

  async switchClient(client: string, target: string) {
    await this.exec(["switch-client", "-c", client, "-t", exact(target)]);
  }

  attachHere(target: string) {
    return runInteractive(this.bin, this.argv(["attach-session", "-t", exact(target)]));
  }

  attachArgv(target: string) {
    return [this.bin, ...this.argv(["attach-session", "-t", exact(target)])];
  }

  async killPane(paneId: string) {
    await this.exec(["kill-pane", "-t", paneId]);
  }

  async killSession(name: string) {
    await this.exec(["kill-session", "-t", exact(name)]);
  }
}
