import { mkdirSync, readdirSync, watch, type FSWatcher } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { agentDisplayName } from "@herdr-tools/utils/agent-display-name";
import { basename } from "@herdr-tools/utils/basename";
import type { TmuxNavigator } from "../navigator";
import { boardRows, countByStatus, currentIndex, initialSelection, isSelectable, moveBy, moveToWaiting, moveToWorkspace, reselect, type SelectableRow } from "./board";
import { repositoryIcon, type Icon } from "./icons";
import { actionOf, isPrintable, splitKeys, type Action } from "./keys";
import { capturedLines } from "./screen";
import { isWide, renderScreen, type Screen } from "./view";

const ESC = "\x1b";
/** 代替画面・カーソルを隠す・行の折り返しなし・フォーカスの出入りの通知 */
const ENTER_SCREEN = `${ESC}[?1049h${ESC}[?25l${ESC}[?7l${ESC}[?1004h`;
const LEAVE_SCREEN = `${ESC}[?1004l${ESC}[?7h${ESC}[?25h${ESC}[?1049l`;
/** 書き換えの途中を見せない（対応しない端末は無視する） */
const SYNC_ON = `${ESC}[?2026h`;
const SYNC_OFF = `${ESC}[?2026l`;

const RELOAD_EVERY_MS = 3000;
const MESSAGE_MS = 5000;
/** tmux.conf の hook が、今いるペインが変わるたびに触れるフォルダー（Herdr app の mod と共用） */
const TMUX_FOCUS_DIR = join(homedir(), ".cache/herdr-tools/tmux-focus");

type View = Awaited<ReturnType<TmuxNavigator["view"]>>;

function watchTmuxFocus(onChange: () => void): FSWatcher | undefined {
  try {
    mkdirSync(TMUX_FOCUS_DIR, { recursive: true });
    const watcher = watch(TMUX_FOCUS_DIR, onChange);
    watcher.on("error", () => {}); // 定期の読み直しがあるので、見張れなくても動く
    return watcher;
  } catch {
    return undefined;
  }
}

/**
 * 一覧を対話で操作する。
 * - residentPane なし（popup）: 移動すると閉じる
 * - residentPane あり（ペイン）: 移動しても閉じない。Esc で元のペインへ戻り、q で閉じる
 */
export async function runUi(nav: TmuxNavigator, opts: { client?: string; residentPane?: string }) {
  const out = process.stdout;
  const stdin = process.stdin;
  if (!stdin.isTTY) throw new Error("ws ui は端末（tmux のペインか popup）から実行してください");

  let view: View | undefined;
  const icons = new Map<string, Icon>();
  /** リポジトリのアイコン。直下のファイル名を見るだけで、開いている間は覚えておく */
  const iconOf = (path: string) => {
    const known = icons.get(path);
    if (known) return known;
    let files: string[] = [];
    try {
      files = readdirSync(path);
    } catch {}
    const icon = repositoryIcon(files);
    icons.set(path, icon);
    return icon;
  };
  const s: Screen = { rows: [], sel: 0, top: 0, query: "", filtering: false, focused: true, resident: !!opts.residentPane, all: false, expanded: false, iconOf, help: false, loaded: false, counts: [], usage: {}, preview: [], nowMs: Date.now() };
  let pageSize = 10;
  let windowWidth: number | undefined;
  let painted: string[] = [];
  let busy = false;
  let loading = false;
  let reloadQueued = false;
  let done = false;
  let answer: (() => Promise<string>) | undefined;
  let messageTimer: ReturnType<typeof setTimeout> | undefined;

  const size = () => ({ columns: out.columns || 80, rows: out.rows || 24 });
  const selected = () => {
    const r = s.rows[s.sel];
    return isSelectable(r) ? r : undefined;
  };

  /** 変わった行だけを書く */
  const render = () => {
    if (done) return;
    s.nowMs = Date.now();
    const { lines, top, pageSize: height } = renderScreen(s, size());
    s.top = top;
    pageSize = height;
    const changed = lines.flatMap((l, i) => (l === painted[i] ? [] : [`${ESC}[${i + 1};1H${l}`]));
    painted = lines;
    if (changed.length) out.write(SYNC_ON + changed.join("") + SYNC_OFF);
  };

  const say = (text: string, error = false) => {
    if (messageTimer) clearTimeout(messageTimer);
    if (done) return;
    s.message = text ? { text, error } : undefined;
    messageTimer = setTimeout(() => {
      s.message = undefined;
      render();
    }, MESSAGE_MS);
  };

  let previewOf: string | undefined;
  let previewTimer: ReturnType<typeof setTimeout> | undefined;
  const loadPreview = async () => {
    const r = selected();
    const pane = !isWide(size()) || !r ? undefined : r.kind === "pane" ? r.ref : r.kind === "worktree" ? r.paneIds[0] : r.kind === "agent" ? view?.idx.panesOf(r.agent.id)[0]?.paneId : undefined;
    const lines = pane ? capturedLines(await nav.tmux.capture(pane)) : r?.kind === "agent" ? ["", `${ESC}[90m会話ペインはまだありません（Enter で開きます）${ESC}[0m`] : [];
    if (selected()?.ref !== r?.ref) return;
    s.preview = lines;
    render();
  };

  const select = (index: number) => {
    s.sel = index;
    const ref = selected()?.ref;
    if (ref === previewOf) return;
    previewOf = ref;
    s.preview = [];
    if (previewTimer) clearTimeout(previewTimer);
    previewTimer = setTimeout(() => void loadPreview(), 60); // 押し続けている間は読まない
  };

  const rowsNow = () => (view ? boardRows(view.snap.tree, view.idx, { query: s.query, expanded: s.expanded || s.all }) : []);

  const setQuery = (query: string) => {
    if (!view) return;
    const before = { ref: selected()?.ref, index: s.sel };
    s.query = query;
    s.rows = rowsNow();
    // 打っている間は、いちばん上の当てはまる行。絞り込みをやめたら、選んでいた行のまま全体に戻す
    select(query ? moveBy(s.rows, 0, 0) : reselect(s.rows, before));
  };

  const reload = async () => {
    if (loading) {
      reloadQueued = true;
      return;
    }
    loading = true;
    try {
      const all = s.all;
      const next = await nav.view({ allEntries: all });
      if (opts.residentPane) windowWidth = await nav.sidebar.settleWidth(opts.residentPane, windowWidth).catch(() => windowWidth);
      // 読んでいる間にカーソルが動いていることがあるので、選択は読み終わった今のものを使う
      const before = { ref: selected()?.ref, index: s.sel };
      const currentBefore = s.rows[currentIndex(s.rows) ?? -1];
      view = next;
      s.rows = rowsNow();
      s.counts = countByStatus(next.snap.tree);
      s.usage = next.snap.usage;
      const current = currentIndex(s.rows);
      const moved = current !== undefined && (s.rows[current] as SelectableRow).ref !== (isSelectable(currentBefore) ? currentBefore.ref : undefined);
      // 操作していない間は、今いる場所にカーソルを付いていかせる
      if (!s.loaded) select(initialSelection(s.rows));
      else if (!s.focused && moved) select(current);
      else select(reselect(s.rows, before));
      s.loaded = true;
      void loadPreview();
    } catch (e) {
      s.loaded = true;
      say(`読み込み失敗: ${(e as Error).message}`, true);
    } finally {
      loading = false;
    }
    render();
    if (reloadQueued) {
      reloadQueued = false;
      void reload();
    }
  };

  /** サイドバーなら、クライアントが今見ているウィンドウに居続ける。一覧の読み直し（git を呼ぶ）を待たずに動く */
  let client: string | undefined;
  let following = false;
  let followQueued = false;
  const followClient = async () => {
    const pane = opts.residentPane;
    if (!pane || done) return;
    if (following) {
      followQueued = true;
      return;
    }
    following = true;
    do {
      followQueued = false;
      client = await nav.sidebar.keepWith(pane, client).catch(() => client);
    } while (followQueued && !done);
    following = false;
  };

  let debounce: ReturnType<typeof setTimeout> | undefined;
  const scheduleReload = (delayMs = 200) => {
    if (debounce) clearTimeout(debounce);
    debounce = setTimeout(() => void reload(), delayMs);
  };

  out.write(ENTER_SCREEN);
  stdin.setRawMode(true);
  stdin.resume();
  render();
  const unsubscribe = nav.core.subscribe(() => scheduleReload());
  const watcher = opts.residentPane ? watchTmuxFocus(() => {
        void followClient();
        scheduleReload(150);
      }) : undefined;
  void followClient();
  const timer = setInterval(() => {
    void followClient(); // hook の設定が無いとき・ズームが解かれたときのため
    void reload();
  }, RELOAD_EVERY_MS);

  await new Promise<void>((resolveDone) => {
    const finish = () => {
      if (done) return;
      done = true;
      stdin.off("data", onData);
      out.off("resize", onResize);
      clearInterval(timer);
      for (const t of [debounce, previewTimer, messageTimer]) if (t) clearTimeout(t);
      unsubscribe();
      watcher?.close();
      try {
        stdin.setRawMode(false);
      } catch {}
      stdin.pause();
      out.write(LEAVE_SCREEN);
      resolveDone();
    };

    const act = async (fn: () => Promise<string | void>) => {
      if (busy) return;
      busy = true;
      say("…");
      render();
      try {
        say((await fn()) || "");
      } catch (e) {
        say((e as Error).message, true);
      } finally {
        busy = false;
      }
      await reload();
    };

    /** 移動をともなう操作。popup なら閉じ、ペインなら絞り込みを解いて残る */
    const goWith = (fn: () => Promise<unknown>) =>
      act(async () => {
        await fn();
        if (!opts.residentPane) return finish();
        s.filtering = false;
        setQuery("");
      });

    const ask = (question: string, run: () => Promise<string>) => {
      s.confirm = question;
      answer = run;
    };

    const escape = () => {
      if (s.help) s.help = false;
      else if (s.filtering || s.query) {
        s.filtering = false;
        setQuery("");
      } else if (opts.residentPane) {
        void nav.tmux.windowOf(opts.residentPane).then((w) => (w ? nav.tmux.focusLastPane(w) : undefined));
      } else finish();
    };

    const perform = (action: Action) => {
      const r = selected();
      switch (action) {
        case "up":
          return select(moveBy(s.rows, s.sel, -1));
        case "down":
          return select(moveBy(s.rows, s.sel, 1));
        case "first":
          return select(moveBy(s.rows, 0, 0));
        case "last":
          return select(moveBy(s.rows, s.rows.length, 0));
        case "pageUp":
          return select(moveBy(s.rows, s.sel, -Math.ceil(pageSize / 2)));
        case "pageDown":
          return select(moveBy(s.rows, s.sel, Math.ceil(pageSize / 2)));
        case "nextWorkspace":
          return select(moveToWorkspace(s.rows, s.sel, 1));
        case "prevWorkspace":
          return select(moveToWorkspace(s.rows, s.sel, -1));
        case "nextWaiting":
          return select(moveToWaiting(s.rows, s.sel, 1));
        case "prevWaiting":
          return select(moveToWaiting(s.rows, s.sel, -1));
        case "filter":
          s.filtering = true;
          return;
        case "eraseChar":
          return setQuery([...s.query].slice(0, -1).join(""));
        case "eraseWord":
          return setQuery(s.query.replace(/\S*\s*$/, ""));
        case "eraseAll":
          return setQuery("");
        case "help":
          s.help = true;
          return;
        case "escape":
          return escape();
        case "quit":
          return finish();
        case "focusIn":
        case "focusOut":
          s.focused = action === "focusIn";
          return;
        case "reload":
          return void reload();
        case "toggleAll":
          s.all = !s.all;
          return void reload();
        case "toggleExpanded": {
          const before = { ref: selected()?.ref, index: s.sel };
          s.expanded = !s.expanded;
          s.rows = rowsNow();
          return select(reselect(s.rows, before));
        }
        case "go":
          return r && void goWith(() => nav.goRef(r.ref, { client: opts.client }));
        case "new":
          return r && r.kind !== "pane" ? void goWith(() => nav.startAgentAndGo(r.worktree.path, {}, { client: opts.client })) : undefined;
        case "resume":
          if (r?.kind !== "agent") return;
          return void act(async () => {
            const res = await nav.core.resume(r.agent.id);
            return res.resumed ? `再開しました: ${r.agent.id}` : `再開不要: ${res.reason}`;
          });
        case "stop": {
          if (r?.kind !== "agent") return;
          const { agent } = r;
          const verb = agent.alive ? "停止" : "削除";
          return ask(`${agentDisplayName(agent)} を${verb}しますか？`, async () => {
            const res = await nav.core.stopAgent(agent.id);
            return res.stopped ? `${verb}しました: ${agentDisplayName(agent)}` : `${verb}できません: ${res.reason}`;
          });
        }
        case "closeSession": {
          if (!r || r.kind === "pane") return;
          const { path } = r.worktree;
          // 今いるセッションを閉じると、端末が tmux から切り離される
          const session = view?.idx.sessionOf(path)?.name;
          const here = view?.idx.facts.panes.some((p) => p.current && p.session === session);
          return ask(here ? `今いる ${session} を閉じて tmux から抜けますか？` : `${basename(path)} の tmux セッションを閉じますか？`, async () => {
            const res = await nav.closeSessionOf(path);
            return res.closed ? `閉じました: ${res.session}` : "tmux セッションはありません";
          });
        }
      }
    };

    const onKey = (key: string) => {
      const action = actionOf(key, s.filtering);
      if (action === "focusIn" || action === "focusOut") return perform(action);
      if (answer) {
        const run = answer;
        answer = undefined;
        s.confirm = undefined;
        if (key === "y" || key === "Y") void act(run);
        return;
      }
      if (s.help && action !== "quit") {
        s.help = false;
        return;
      }
      if (action) perform(action);
      else if (s.filtering && isPrintable(key)) setQuery(s.query + key);
    };

    // 全角文字の途中で入力が分かれて届いても、つなげて読む
    const decoder = new TextDecoder();
    const onData = (buf: Buffer) => {
      for (const key of splitKeys(decoder.decode(buf, { stream: true }))) if (!done) onKey(key);
      render();
    };
    const onResize = () => {
      painted = [];
      out.write(`${ESC}[2J`);
      render();
      void followClient(); // 本体のペインが終わると、サイドバーが広がる
      scheduleReload(100);
    };
    stdin.on("data", onData);
    out.on("resize", onResize);
    void reload();
  });
}
