import { mkdirSync, watch, type FSWatcher } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { agentDisplayName } from "@herdr-tools/utils/agent-display-name";
import { basename } from "@herdr-tools/utils/basename";
import { readFolded, toggleFolded } from "../fold-state";
import type { WorkspaceNode, WorktreeNode } from "@herdr-tools/ws-core";
import type { TmuxNavigator } from "../navigator";
import { agentAt, boardRows, countByStatus, currentCursor, cursorAt, filterWords, initialCursor, isSelectable, moveAmong, moveBy, moveInRow, moveToWaiting, moveToWorkspace, reselect, worktreeCandidates, type Cursor } from "./board";
import { changeRows, isOpenable, moveToSection, type ChangeRow, type OpenCommit } from "../plans/branch-changes";
import type { PullRequestLookup } from "../plans/pull-request";
import { pullRequestRows, type PullRequestItem } from "../plans/pull-requests";
import { worktreeDisplayName } from "@herdr-tools/utils/worktree-display-name";
import { boardColors, type AppTheme } from "./colors";
import { actionOf, isPrintable, splitKeys, type Action } from "./keys";
import { capturedLines } from "./screen";
import { isWide, renderScreen, type ChangesScreen, type PullRequestsScreen, type Screen } from "./view";

const ESC = "\x1b";
/** 代替画面・カーソルを隠す・行の折り返しなし・フォーカスの出入りの通知 */
const ENTER_SCREEN = `${ESC}[?1049h${ESC}[?25l${ESC}[?7l${ESC}[?1004h`;
const LEAVE_SCREEN = `${ESC}[?1004l${ESC}[?7h${ESC}[?25h${ESC}[?1049l`;
/** 書き換えの途中を見せない（対応しない端末は無視する） */
const SYNC_ON = `${ESC}[?2026h`;
const SYNC_OFF = `${ESC}[?2026l`;

const RELOAD_EVERY_MS = 3000;
const MESSAGE_MS = 5000;
/** プルリクエストを調べ直す間隔（gh は GitHub に問い合わせるので、一覧の読み直しには合わせない） */
const PULL_REQUEST_FRESH_MS = 60_000;
/** 選んだ行に留まってから、プルリクエストを調べるまで */
const PULL_REQUEST_DELAY_MS = 300;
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
export async function runUi(nav: TmuxNavigator, opts: { client?: string; residentPane?: string; theme: AppTheme; /** 畳んだ workspace を覚えるファイル */ foldedPath: string; /** サイドバーの幅を覚えるファイル */ widthPath: string; /** プルリクエストのブランチの worktree を用意する */ preparePrWorktree: (repository: string, number: number) => Promise<{ path: string }> }) {
  const out = process.stdout;
  const stdin = process.stdin;
  if (!stdin.isTTY) throw new Error("ws ui は端末（tmux のペインか popup）から実行してください");

  let view: View | undefined;
  const s: Screen = { colors: boardColors(opts.theme), rows: [], at: { row: 0 }, top: 0, query: "", filtering: false, focused: true, resident: !!opts.residentPane, all: false, expanded: false, help: false, loaded: false, counts: [], usage: {}, preview: [], nowMs: Date.now() };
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
    const r = s.rows[s.at.row];
    return isSelectable(r) ? r : undefined;
  };
  const selectedAgent = () => agentAt(selected(), s.at.ref);

  /** 調べたプルリクエスト（worktree の場所とブランチごと） */
  const pullRequests = new Map<string, { found?: PullRequestLookup; atMs: number }>();
  const pullRequestKey = () => {
    const wt = selected()?.worktree;
    return wt?.exists ? `${wt.path}\0${wt.branch ?? ""}` : undefined;
  };
  let pullRequestTimer: ReturnType<typeof setTimeout> | undefined;
  /** 選んでいる worktree のプルリクエストを、古ければ調べる。調べている間は前の結果を出しておく */
  const loadPullRequest = () => {
    if (pullRequestTimer) clearTimeout(pullRequestTimer);
    pullRequestTimer = setTimeout(async () => {
      const key = pullRequestKey();
      const path = selected()?.worktree.path;
      if (done || !key || !path) return;
      const known = pullRequests.get(key);
      if (known && Date.now() - known.atMs < PULL_REQUEST_FRESH_MS) return;
      pullRequests.set(key, { found: known?.found, atMs: Date.now() }); // 答えを待つ間に、もう一度調べない
      const found = await nav.github.pullRequest(path).catch((): PullRequestLookup => ({ kind: "unavailable" }));
      pullRequests.set(key, { found, atMs: Date.now() });
      render();
    }, PULL_REQUEST_DELAY_MS);
  };

  /** 変わった行だけを書く */
  const render = () => {
    if (done) return;
    s.nowMs = Date.now();
    s.pullRequest = pullRequests.get(pullRequestKey() ?? "")?.found;
    const { lines, top, pageSize: height } = renderScreen(s, size());
    (s.help ? s : (s.pullRequests ?? s.changes ?? s)).top = top;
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
    const { ref } = s.at;
    const agent = selectedAgent();
    const pane = !isWide(size()) || !r ? undefined : agent ? view?.idx.panesOf(agent.id)[0]?.paneId : r.kind === "pane" ? r.ref : r.kind === "worktree" ? r.paneIds[0] : undefined;
    const lines = pane ? capturedLines(await nav.tmux.capture(pane)) : agent ? ["", s.colors.dim("No conversation pane yet (Enter to open)")] : [];
    if (s.at.ref !== ref) return;
    s.preview = lines;
    render();
  };

  const select = (at: Cursor) => {
    s.at = at;
    const { ref } = at;
    loadPullRequest();
    if (ref === previewOf) return;
    previewOf = ref;
    s.preview = [];
    if (previewTimer) clearTimeout(previewTimer);
    previewTimer = setTimeout(() => void loadPreview(), 60); // 押し続けている間は読まない
  };

  /** ghq の全 worktree。+ で探している間だけ使う */
  let candidates: View | undefined;
  let beforeAdding = s.at;
  /** 加えた worktree。一覧に出たら、そこを選ぶ */
  let added: string | undefined;
  const rowsNow = () => {
    if (s.adding) return candidates ? worktreeCandidates(candidates.snap.tree, candidates.idx, s.query) : [];
    return view ? boardRows(view.snap.tree, view.idx, { query: s.query, expanded: s.expanded || s.all, folded: readFolded(opts.foldedPath) }) : [];
  };

  const startAdding = async () => {
    const adding = { loaded: false };
    beforeAdding = s.at;
    candidates = undefined;
    s.adding = adding;
    s.filtering = true;
    s.rows = rowsNow();
    select({ row: 0 });
    try {
      const all = await nav.view({ allEntries: true });
      if (s.adding !== adding) return;
      candidates = all;
      adding.loaded = true;
      setQuery(s.query);
    } catch (e) {
      if (s.adding !== adding) return;
      stopAdding();
      say(`Load failed: ${(e as Error).message}`, true);
    }
    render();
  };
  const stopAdding = () => {
    s.adding = undefined;
    s.filtering = false;
    s.query = "";
    s.rows = rowsNow();
    select(reselect(s.rows, beforeAdding));
  };
  /** tmux セッションがある worktree は一覧に出るので、移らずにセッションだけを作る */
  const addWorktree = async (path: string) => {
    const { created } = await nav.addSession(path);
    const workspace = candidates?.snap.tree.workspaces.find((w) => w.worktrees.some((wt) => wt.path === path));
    if (workspace && readFolded(opts.foldedPath).has(workspace.path)) toggleFolded(opts.foldedPath, workspace.path);
    added = path;
    stopAdding();
    return `${created ? "Added" : "Already listed"}: ${basename(path)}`;
  };

  const toggleFold = (path: string) => {
    try {
      toggleFolded(opts.foldedPath, path);
    } catch (e) {
      return say(`Fold failed: ${(e as Error).message}`, true);
    }
    s.rows = rowsNow();
    select(reselect(s.rows, s.at));
  };

  const setQuery = (query: string) => {
    if (!view) return;
    const before = s.at;
    s.query = query;
    s.rows = rowsNow();
    // 打っている間は、いちばん上の当てはまる行。絞り込みをやめたら、選んでいた行のまま全体に戻す
    select(query ? cursorAt(s.rows, moveBy(s.rows, 0, 0)) : reselect(s.rows, before));
  };

  /** 変更とコミットを読む。読んでいる間に別の worktree へ切り替えていたら捨てる */
  const loadChanges = async () => {
    const path = s.changes?.path;
    if (!path) return;
    const data = await nav.changes.read(path);
    if (s.changes?.path !== path) return;
    s.changes.data = data;
    arrangeChanges(s.changes);
  };
  /** 行を組み直す。選んでいたものが残っていれば選んだままにする */
  const arrangeChanges = (v: ChangesScreen) => {
    if (!v.data) return;
    const rows = changeRows(v.data, v.open);
    const old = v.rows[v.sel];
    const same = isOpenable(old) ? rows.findIndex((r) => isOpenable(r) && r.id === old.id) : -1;
    v.sel = same >= 0 ? same : moveChange(rows, v.sel, 0);
    v.rows = rows;
  };
  /** コミットのファイル一覧を開く（同時に 1 つだけ）。hash が無ければ閉じる */
  const openCommit = (v: ChangesScreen, hash?: string) => {
    const open: OpenCommit | undefined = hash ? { hash } : undefined;
    v.open = open;
    arrangeChanges(v);
    if (!open) return;
    void nav.changes
      .commitFiles(v.path, open.hash)
      .then((files) => {
        open.files = files;
        if (v.open === open) arrangeChanges(v);
      })
      .catch((e) => {
        if (v.open === open) openCommit(v);
        say(`Load failed: ${(e as Error).message}`, true);
      })
      .then(render);
  };
  const moveChange = (rows: ReturnType<typeof changeRows>, from: number, delta: number) => moveAmong(rows.flatMap((r, i) => (isOpenable(r) ? [i] : [])), from, delta);

  /** 選んでいる worktree の変更とコミットに切り替える */
  const openChanges = () => {
    const wt = selected()?.worktree;
    if (!wt || s.changes?.path === wt.path) return;
    if (!wt.exists) return say("Worktree folder is missing", true);
    const repository = view?.snap.tree.workspaces.find((w) => w.worktrees.includes(wt))?.name ?? "";
    s.changes = { path: wt.path, repository: repository.slice(repository.lastIndexOf("/") + 1), branch: worktreeDisplayName(wt), rows: [], sel: 0, top: 0 };
  };

  const showChanges = () => {
    openChanges();
    void loadChanges()
      .catch((e) => say(`Load failed: ${(e as Error).message}`, true))
      .then(render);
  };

  /** 読んだプルリクエストの一覧（リポジトリと、出す範囲ごと）。開き直したときと読み直している間に出しておく */
  const pullRequestLists = new Map<string, { items?: PullRequestItem[]; error?: string; atMs: number }>();
  const listKey = (v: PullRequestsScreen) => `${v.workspace}\0${v.all}`;
  /** 行を組み直す。選んでいたものが残っていれば選んだままにする */
  const arrangePullRequests = (v: PullRequestsScreen) => {
    const known = pullRequestLists.get(listKey(v));
    const chosen = v.rows[v.sel]?.number;
    v.items = known?.items;
    v.error = known?.error;
    v.rows = pullRequestRows(v.items ?? [], filterWords(v.query), v.branch);
    const same = v.rows.findIndex((pr) => pr.number === chosen);
    v.sel = same >= 0 ? same : Math.max(0, Math.min(v.sel, v.rows.length - 1));
  };
  const loadPullRequests = async ({ force = false } = {}) => {
    const v = s.pullRequests;
    if (!v) return;
    const key = listKey(v);
    const known = pullRequestLists.get(key);
    if (known && !force && Date.now() - known.atMs < PULL_REQUEST_FRESH_MS) return;
    pullRequestLists.set(key, { ...known, atMs: Date.now() }); // 答えを待つ間に、もう一度調べない
    const read = await nav.github.pullRequests(v.path, v.all).then((items) => ({ items }), (e: Error) => ({ items: known?.items, error: e.message }));
    pullRequestLists.set(key, { ...read, atMs: Date.now() });
    if (s.pullRequests) arrangePullRequests(s.pullRequests);
    render();
  };
  /** 選んでいる行のリポジトリのプルリクエストに切り替える */
  const openPullRequests = () => {
    const row = s.rows[s.at.row];
    const workspace = row?.kind === "workspace" ? row.workspace : view?.snap.tree.workspaces.find((w) => w.worktrees.some((wt) => wt.path === selected()?.worktree.path));
    if (!workspace) return;
    const isHere = (wt: WorktreeNode) => !!view?.idx.otherPanesOf(wt.path).some((p) => p.current) || wt.agents.some((a) => view?.idx.isCurrentAgent(a.id));
    const branch = (selected()?.worktree ?? workspace.worktrees.find(isHere))?.branch ?? undefined;
    const path = workspace.worktrees.find((wt) => wt.exists)?.path;
    if (!path) return say("Worktree folder is missing", true);
    const shown = s.pullRequests;
    s.pullRequests = shown?.workspace === workspace.path ? { ...shown, path, branch } : { workspace: workspace.path, path, branch, repository: basename(workspace.path), all: false, query: "", filtering: false, rows: [], sel: 0, top: 0 };
    arrangePullRequests(s.pullRequests);
    void loadPullRequests();
  };
  const setPullRequestQuery = (v: PullRequestsScreen, query: string) => {
    v.query = query;
    if (query) {
      // 打っている間は、いちばん上の当てはまる行
      v.rows = [];
      v.sel = 0;
    }
    arrangePullRequests(v);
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
      if (opts.residentPane) windowWidth = await nav.sidebar.settleWidth(opts.residentPane, windowWidth, opts.widthPath).catch(() => windowWidth);
      // 読んでいる間にカーソルが動いていることがあるので、選択は読み終わった今のものを使う
      const before = s.at;
      const currentBefore = currentCursor(s.rows)?.ref;
      view = next;
      s.rows = rowsNow();
      s.counts = countByStatus(next.snap.tree);
      s.usage = next.snap.usage;
      const current = currentCursor(s.rows);
            // 操作していない間は、今いる場所にカーソルを付いていかせる
      const addedRow = s.adding ? -1 : s.rows.findIndex((r) => r.kind === "worktree" && r.ref === added);
      if (addedRow >= 0) {
        select({ row: addedRow, ref: added });
        added = undefined;
      } else if (!s.loaded) select(initialCursor(s.rows));
      else if (!s.focused && current && current.ref !== currentBefore) {
        select(current);
        // 変更やプルリクエストを出しているときは、今いる worktree のものに替える
        if (s.changes) openChanges();
        if (s.pullRequests) openPullRequests();
      }
      else select(reselect(s.rows, before));
      s.loaded = true;
      loadPullRequest();
      void loadPullRequests();
      await loadChanges();
      void loadPreview();
    } catch (e) {
      s.loaded = true;
      loadPullRequest();
      say(`Load failed: ${(e as Error).message}`, true);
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
      for (const t of [debounce, previewTimer, messageTimer, pullRequestTimer]) if (t) clearTimeout(t);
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

    /** 一覧に出る理由（エージェントと tmux セッション）を無くす。ファイルには触れない */
    const askToRemove = (workspace: WorkspaceNode) => {
      const sessionOf = (wt: WorktreeNode) => view?.idx.sessionOf(wt.path)?.name;
      const used = workspace.worktrees.filter((wt) => wt.agents.length > 0 || sessionOf(wt));
      if (used.length === 0) return say("No agents or sessions to close");
      const here = view?.idx.facts.panes.find((p) => p.current)?.session;
      const isHere = (wt: WorktreeNode) => here !== undefined && sessionOf(wt) === here;
      const agents = used.flatMap((wt) => wt.agents).filter((a) => a.alive).length;
      const sessions = used.filter(sessionOf).length;
      const effects = [
        ...(agents ? [`stop ${agents} agent${agents > 1 ? "s" : ""}`] : []),
        ...(sessions ? [`close ${sessions} session${sessions > 1 ? "s" : ""}`] : []),
        ...(used.some(isHere) ? ["leave tmux (you are here)"] : []),
      ];
      const name = basename(workspace.path);
      ask(`Remove ${name}? ${effects.length ? `Will ${effects.join(", ")}. ` : ""}Files stay.`, async () => {
        // 今いるセッションを閉じると、この画面も終わるので最後にする
        for (const wt of [...used].sort((a, b) => Number(isHere(a)) - Number(isHere(b)))) await nav.closeSessionOf(wt.path, { stopAgents: true });
        return `Removed: ${name}`;
      });
    };

    const escape = () => {
      if (s.help) s.help = false;
      else if (s.changes) s.changes = undefined;
      else if (s.pullRequests?.filtering || s.pullRequests?.query) {
        s.pullRequests.filtering = false;
        setPullRequestQuery(s.pullRequests, "");
      } else if (s.pullRequests) s.pullRequests = undefined;
      else if (s.adding) stopAdding();
      else if (s.filtering || s.query) {
        s.filtering = false;
        setQuery("");
      } else if (opts.residentPane) {
        void nav.tmux.windowOf(opts.residentPane).then((w) => (w ? nav.tmux.focusLastPane(w) : undefined));
      } else finish();
    };

    /** 上下に動くキーなら、動く行の数 */
    const stepOf = (action: Action, rows: number) => {
      const half = Math.ceil(pageSize / 2);
      const steps: Partial<Record<Action, number>> = { up: -1, down: 1, first: -rows, last: rows, pageUp: -half, pageDown: half };
      return steps[action];
    };

    /** プルリクエストを出しているときの操作。ここに無いキー（起動・停止など）は、一覧が見えていないので効かない */
    const performInPullRequests = (action: Action, v: PullRequestsScreen) => {
      const pr = v.rows[v.sel];
      const delta = stepOf(action, v.rows.length);
      if (delta !== undefined) {
        v.sel = Math.max(0, Math.min(v.rows.length - 1, v.sel + delta));
        return;
      }
      switch (action) {
        case "togglePullRequests":
          s.pullRequests = undefined;
          return;
        case "go":
        case "browse":
          return pr && void act(() => nav.github.openPullRequest(v.path, pr.number));
        case "prWorktree":
          return (
            pr &&
            void goWith(async () => {
              const { path } = await opts.preparePrWorktree(v.path, pr.number);
              await nav.goRef(path, { client: opts.client });
            })
          );
        case "toggleAll":
          v.all = !v.all;
          arrangePullRequests(v);
          return void loadPullRequests();
        case "filter":
          v.filtering = true;
          return;
        case "eraseChar":
          return setPullRequestQuery(v, [...v.query].slice(0, -1).join(""));
        case "eraseWord":
          return setPullRequestQuery(v, v.query.replace(/\S*\s*$/, ""));
        case "eraseAll":
          return setPullRequestQuery(v, "");
      }
    };

    /** 変更とコミットを出しているときの操作。ここに無いキー（起動・停止など）は、一覧が見えていないので効かない */
    const performInChanges = (action: Action, v: ChangesScreen) => {
      const rows = v.rows;
      const row = rows[v.sel];
      const delta = stepOf(action, rows.length);
      if (delta !== undefined) {
        v.sel = moveChange(rows, v.sel, delta);
        return;
      }
      switch (action) {
        case "nextWorkspace":
        case "prevWorkspace":
          v.sel = moveToSection(rows, v.sel, action === "nextWorkspace" ? 1 : -1);
          return;
        case "toggleChanges":
          return escape();
        case "prevInRow": {
          // ファイルの行からは、持ち主のコミットへ戻って閉じる
          const at = rows.findIndex((r) => r.kind === "commit" && r.id === v.open?.hash);
          if (row?.kind === "commit" ? row.id !== v.open?.hash : row?.kind !== "file" || row.source.kind !== "commit") return;
          v.sel = at;
          return openCommit(v);
        }
        case "nextInRow":
          if (row?.kind === "commit" && v.open?.hash !== row.id) openCommit(v, row.id);
          return;
        case "go":
          if (row?.kind === "commit") return openCommit(v, v.open?.hash === row.id ? undefined : row.id);
          return openDiff(v, row);
        case "openDiff":
          return openDiff(v, row);
        case "browse": {
          const hash = row?.kind === "commit" ? row.id : row?.kind === "file" && row.source.kind === "commit" ? row.source.rev : undefined;
          return void act(() => (hash ? nav.github.openCommit(v.path, hash) : nav.github.openWorktree(v.path)));
        }
      }
    };
    const openDiff = (v: ChangesScreen, row: ChangeRow | undefined) => {
      if (!isOpenable(row)) return;
      const what = row.kind === "commit" ? { source: { kind: "commit" as const, rev: row.commit.hash } } : { source: row.source, file: row.file.path };
      void goWith(() => nav.openInHunk(v.path, { ...what, client: opts.client }));
    };

    const SHARED: readonly Action[] = ["help", "escape", "quit", "focusIn", "focusOut", "reload"];

    const perform = (action: Action) => {
      if (s.changes && !SHARED.includes(action)) return performInChanges(action, s.changes);
      if (s.pullRequests && !SHARED.includes(action)) return performInPullRequests(action, s.pullRequests);
      const r = selected();
      const agent = selectedAgent();
      const toRow = (row: number) => (row === s.at.row ? undefined : select(cursorAt(s.rows, row)));
      switch (action) {
        case "up":
          return toRow(moveBy(s.rows, s.at.row, -1));
        case "down":
          return toRow(moveBy(s.rows, s.at.row, 1));
        case "first":
          return toRow(moveBy(s.rows, 0, 0));
        case "last":
          return toRow(moveBy(s.rows, s.rows.length, 0));
        case "pageUp":
          return toRow(moveBy(s.rows, s.at.row, -Math.ceil(pageSize / 2)));
        case "pageDown":
          return toRow(moveBy(s.rows, s.at.row, Math.ceil(pageSize / 2)));
        case "prevInRow":
          return select(moveInRow(s.rows, s.at, -1));
        case "nextInRow":
          return select(moveInRow(s.rows, s.at, 1));
        case "nextWorkspace":
          return toRow(moveToWorkspace(s.rows, s.at.row, 1));
        case "prevWorkspace":
          return toRow(moveToWorkspace(s.rows, s.at.row, -1));
        case "nextWaiting":
          return select(moveToWaiting(s.rows, s.at, 1));
        case "prevWaiting":
          return select(moveToWaiting(s.rows, s.at, -1));
        case "add":
          return void startAdding();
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
          pullRequests.delete(pullRequestKey() ?? "");
          void loadPullRequests({ force: true });
          return void reload();
        case "toggleAll":
          s.all = !s.all;
          return void reload();
        case "toggleChanges":
          return showChanges();
        case "togglePullRequests":
          return openPullRequests();
        case "browse": {
          const wt = selected()?.worktree;
          if (!wt) return;
          if (!wt.exists) return say("Worktree folder is missing", true);
          return void act(() => nav.github.openWorktree(wt.path));
        }
        case "toggleExpanded": {
          const before = s.at;
          s.expanded = !s.expanded;
          s.rows = rowsNow();
          return select(reselect(s.rows, before));
        }
        case "go": {
          if (s.adding) return r && void act(() => addWorktree(r.worktree.path));
          const row = s.rows[s.at.row];
          if (row?.kind === "workspace" && row.foldable) return toggleFold(row.workspace.path);
          return r && void goWith(() => nav.goRef(s.at.ref ?? r.ref, { client: opts.client }));
        }
        case "new":
          return r && r.kind !== "pane" ? void goWith(() => nav.startAgentAndGo(r.worktree.path, {}, { client: opts.client })) : undefined;
        case "resume":
          if (!agent) return;
          return void act(async () => {
            const res = await nav.core.resume(agent.id);
            return res.resumed ? `Resumed: ${agent.id}` : `Not resumed: ${res.reason}`;
          });
        case "stop": {
          if (!agent) return;
          const [verb, past] = agent.alive ? (["Stop", "Stopped"] as const) : (["Delete", "Deleted"] as const);
          return ask(`${verb} ${agentDisplayName(agent)}?`, async () => {
            const res = await nav.core.stopAgent(agent.id);
            return res.stopped ? `${past}: ${agentDisplayName(agent)}` : `Not ${past.toLowerCase()}: ${res.reason}`;
          });
        }
        case "closeSession": {
          const row = s.rows[s.at.row];
          if (row?.kind === "workspace" && row.foldable) return askToRemove(row.workspace);
          if (!r || r.kind === "pane") return;
          const { path } = r.worktree;
          // 今いるセッションを閉じると、端末が tmux から切り離される
          const session = view?.idx.sessionOf(path)?.name;
          const here = view?.idx.facts.panes.some((p) => p.current && p.session === session);
          return ask(here ? `Close ${session} (you are here) and leave tmux?` : `Close tmux session of ${basename(path)}?`, async () => {
            const res = await nav.closeSessionOf(path);
            return res.closed ? `Closed: ${res.session}` : "No tmux session";
          });
        }
      }
    };

    const onKey = (key: string) => {
      const prs = s.pullRequests;
      const { filtering } = prs ?? s;
      const action = actionOf(key, filtering);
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
      else if (filtering && isPrintable(key)) {
        if (prs) setPullRequestQuery(prs, prs.query + key);
        else setQuery(s.query + key);
      }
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
