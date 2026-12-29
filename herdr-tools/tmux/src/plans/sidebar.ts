/** サイドバー（ws sidebar が開く、一覧を常に出しておくペイン）の印。値は、サイドバーの幅 */
export const SIDEBAR_PANE_OPTION = "@ws_sidebar";
/** サイドバーを置く前のウィンドウの並び。サイドバーがよそへ移ったあと、元の幅に戻すためにウィンドウへ残す */
export const LAYOUT_BEFORE_SIDEBAR_OPTION = "@ws_layout_before_sidebar";
export const SIDEBAR_WIDTH = 42;

export interface SidebarPane {
  paneId: string;
  windowId: string;
  focused: boolean;
  /** 置くときの幅（開いたときの幅か、そのあと手で変えた幅） */
  baseWidth: number;
  width: number;
  left: number;
  height: number;
  windowWidth: number;
  windowHeight: number;
}

export type SidebarMove = { kind: "open" } | { kind: "focus" | "bring" | "back"; sidebar: SidebarPane };

/**
 * ws sidebar を押したときにすること。
 * - back: もうサイドバーにいる → 元のペインへ戻る（サイドバーは出したまま）
 * - focus: 今のウィンドウにある → そこへ移る
 * - bring: どのクライアントにも見えていないウィンドウにある → 今のウィンドウへ持ってくる
 * - open: 無い、またはほかのクライアントが見ている（取り上げない） → 新しく開く
 */
export function decideSidebar(sidebars: SidebarPane[], hereWindowId: string, shownWindowIds: string[]): SidebarMove {
  const here = sidebars.find((s) => s.windowId === hereWindowId);
  if (here) return { kind: here.focused ? "back" : "focus", sidebar: here };
  const hidden = sidebars.find((s) => !shownWindowIds.includes(s.windowId));
  return hidden ? { kind: "bring", sidebar: hidden } : { kind: "open" };
}

/** 左端に、ウィンドウの高さいっぱいで立っているか。tiled などで格子の 1 マスになっていれば false */
export function isDocked(s: SidebarPane) {
  return s.left === 0 && s.height === s.windowHeight;
}

/** 本体のペインを潰さないよう、ウィンドウの半分までにする */
export function widthIn(windowWidth: number, wanted: number) {
  return Math.max(1, Math.min(wanted, Math.floor(windowWidth / 2)));
}

/**
 * 幅が、置いたときの幅とずれていたらすること。seenWindowWidth は、前に見たときのウィンドウの幅。
 * - restore: 端末の大きさが変わった。tmux は増減を全部のペインに割り振るので（大きく縮めるとサイドバーが 1 桁になる）、元の幅に戻す
 * - remember: 端末は同じ大きさなので、手で変えた幅。これからの幅として覚える
 */
export function planWidth(s: SidebarPane, seenWindowWidth: number | undefined): { kind: "restore" | "remember"; width: number } | undefined {
  const wanted = widthIn(s.windowWidth, s.baseWidth);
  const alone = s.width === s.windowWidth; // 会話ペインを並べ直す間、ひとりだけのウィンドウに外している
  if (!isDocked(s) || alone || s.width === wanted) return undefined;
  return s.windowWidth === seenWindowWidth ? { kind: "remember", width: s.width } : { kind: "restore", width: wanted };
}
