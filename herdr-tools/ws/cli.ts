#!/usr/bin/env bun

import { homedir } from "node:os";
import { join, resolve as resolvePath } from "node:path";
import { expandHome } from "@herdr-tools/utils/expand-home";
import { agentsInMissingWorktrees, looksLikePath, prWorktreeMessage, worktreeCreatedMessage } from "@herdr-tools/ws-core";
import { isPaneId, itemId, itemLabel, MIN_SIDEBAR_WIDTH, parseEditFile, parseHunkSource, readSidebarWidth, renderText, runUi, sessionsOfMissingWorktrees, toListJson, usageLine } from "@herdr-tools/tmux";
import { composeFromEnv } from "./src/compose-from-env";
import { readAppTheme } from "./src/read-app-theme";
import { readDefaultClaudeArgs } from "./src/read-default-claude-args";

const cacheFile = (name: string) => join(process.env.XDG_CACHE_HOME || join(process.env.HOME || homedir(), ".cache"), "herdr-tools", name);
const sidebarWidthFile = cacheFile("sidebar-width.json");

const USAGE = `ws - エージェントを workspace > worktree > agent で一覧・移動する

使い方:
  ws list [--json] [--all]                         一覧（--all で ghq の全エントリ）
  ws go <ref> [--client <name> | --from-app] [--dry-run]
                                                   移動。ref は worktree のパスかエージェントの id／名前
  ws new [<worktree>] [--color <色>] [--here | --attach] [--client <name> | --from-app] [--no-default-claude-args] [-- <claude の引数>]
                                                   エージェント起動。--here は今の端末で会話、--attach は agents ウィンドウへ移動。
                                                   claude には「既定の引数」「-- の後ろの引数」の順で渡す（下の「claude の既定の引数」を参照）。
                                                   --color は、プロンプトの枠の線の色（#rrggbb・#rgb・rgb(r,g,b)・ansi256(n)・ansi:<名前>）。付けたエージェントは ws color で色を変えられる
  ws create <branch> [<worktree>] [--from <rev>] [--no-agent] [--color <色>] [--here | --attach] [--client <name> | --from-app] [--no-default-claude-args] [-- <claude の引数>]
                                                   ブランチの worktree を本体の横に作り、そこでエージェントを起動する（--no-agent で起動しない。--color・--here・--attach・--no-default-claude-args は ws new と同じ）。
                                                   新しいブランチは --from、origin の同じ名前のブランチ、<worktree>（既定は今いる場所）の HEAD の順で分ける元を決める
  ws destroy <worktree> [--force] [--dry-run]      worktree のエージェントを止め、worktree とブランチ（マージ済みのときだけ）を消し、tmux セッションを閉じる。
                                                   未コミットの変更・追跡されていないファイル・submodule があれば --force が要る。本体の worktree は消さない
  ws resume <agent> [--no-default-claude-args]     再開できるなら claude --resume <id> <既定の引数> を送る（何度呼んでも安全）
  ws stop <agent>                                  エージェントを止め、終了を待って一覧から消す（<agent> は id か名前）
  ws color <agent> <色>                            --color を付けて起動したエージェントの、プロンプトの枠の線の色を変える（起動中のセッションに反映される）
  ws close [<ref>] [--stop-agents]                 ref（既定は今いる worktree）の tmux セッションを閉じる。エージェントは止めない。
                                                   --stop-agents を付けると、その worktree のエージェントをすべて止めて一覧から消してから閉じる。
                                                   ref が tmux のペインの id（%12）なら、そのペインだけを閉じる
  ws panes [-a] [--pane <pane_id>] [--max <n>]     今の worktree のエージェントを agents ウィンドウに並べる（他の場所の会話ペインは移して集める）
  ws next [--prev] [--client <name> | --from-app] [--list]
                                                   blocked → done → idle の順の列を巡回（3 秒以内に続けて押すと前回の続き、間が空くと先頭から。--prev で後ろへ。--list は移動せず列を順に出す。--from-app は移動後に Ghostty を前に出す）
  ws step [--prev] [--pane <pane_id>] [--client <name> | --from-app] [--list]
                                                   サイドバーの並び順で 1 つ下（--prev で上）の行へ移動（--list は移動せず並びを出す。今いる行は先頭に * を付ける）
  ws hunk [<worktree>] [--commit <hash> | --pr <number> | --gh-commit <sha> | --range <ref>...<ref> | --against <rev>] [--file <path>] [--sidebar] [--client <name> | --from-app [--no-focus]]
                                                   ws hunk [<worktree>] --close は、その worktree の hunk ウィンドウを閉じる。
                                                   差分を hunk で開く。--sidebar は hunk のファイルツリーを出す。--no-focus は --from-app のとき Ghostty を前に出さない。--commit なら hunk show <hash>、--pr なら GitHub のプルリクエスト全体（hunk gh pr）、--gh-commit なら GitHub のコミット（hunk gh commit）、--range ならブランチ間の差分（hunk diff <range>）、--against なら作業ツリーと <rev> の差分（hunk diff <rev>。未コミットも含む）、無ければ未コミットの変更（hunk diff）。--file のファイルへ移る。
                                                   hunk のセッションがあれば中身を入れ替え、無ければ tmux セッションの hunk ウィンドウで起動する（HUNK_BIN で実行ファイルを指定）
  ws edit <worktree> --file <path> [--client <name> | --from-app]
                                                   ファイルを $EDITOR で開く。EDITOR は tmux のグローバルな環境（set-environment -g EDITOR）のもの。nvim なら tmux セッションごとに 1 つの edit ウィンドウの nvim に開かせ、そうでなければそのファイル専用のウィンドウで起動して、クライアントをそこへ移す
  ws pr <number> [<worktree>] [--no-go] [--client <name> | --from-app]
                                                   プルリクエストのブランチの worktree を用意する（無ければ本体の横に作り、あれば早送りできるときだけ最新にする。エージェントは起動しない）。そのあと tmux セッションへ移る（--no-go で移らない）
  ws changes [--json] <worktree>...               worktree ごとの変更量（ベースブランチから分かれた点と作業ツリーの差の +/− 行数。未コミット・追跡されていないファイルも含む）
  ws sidebar [--pane <pane_id>] [--width <n>]      対話一覧を、今のウィンドウの左端のペインに出しておく。移動しても閉じず、ついてくる。
                                                   もう出ていればそこへ移り、サイドバーの中で呼ぶと元のペインへ戻る（--width の既定は、前に手で変えた幅。無ければ 28）
  ws ui [--client <name>]                          対話一覧。popup では移動すると閉じ、ペインでは残る
  ws hook session-start                            Claude Code の SessionStart hook
  ws statusline [--quiet]                          Claude Code の statusLine。5h / 週の利用上限を記録して表示する
  ws prune [--dry-run] [--yes]                     場所が消えた worktree のセッション・エージェントを片付ける

claude の既定の引数:
  ws が起動・再開する claude に毎回渡す引数を、設定ファイル ~/.config/herdr-tools/config.json（XDG_CONFIG_HOME があれば、その下の herdr-tools/config.json）の claudeArgs に書く。
    { "claudeArgs": ["--permission-mode", "bypassPermissions"] }
  渡す先は、ws new・ws create・ws ui の起動と、ws resume・ws ui の再開。ユーザーが自分で起動する claude には渡さない。
  ws new・ws create は「既定の引数」「-- の後ろの引数」の順で claude に渡す。同じオプションを両方に書いたときに claude がどちらを使うかは確かめていないので、
  既定の引数と違う値で起動するときは --no-default-claude-args を付けて、既定の引数を渡さずに起動する。
    ws new --no-default-claude-args -- --permission-mode plan "<依頼の文>"
  ws resume は、起動のときの引数を引き継がず、今の設定ファイルの既定の引数だけを渡す（--no-default-claude-args で起動したエージェントにも渡す。渡さずに再開するときは ws resume <agent> --no-default-claude-args）。
`;

/** claude を起動・再開するコマンド。hook や statusline など、ほかのコマンドは設定ファイルを読まない（設定ファイルの誤りで止めない） */
const COMMANDS_THAT_RUN_CLAUDE = new Set(["new", "create", "resume", "ui"]);

const VALUE_FLAGS =new Set(["--client", "--pane", "--max", "--commit", "--file", "--pr", "--gh-commit", "--range", "--against", "--from", "--color", "--width"]);

function parseArgs(argv: string[]) {
  const positional: string[] = [];
  const flags = new Map<string, string | true>();
  let rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--") {
      rest = argv.slice(i + 1);
      break;
    }
    if (a.startsWith("--") && a.includes("=")) {
      const [k, ...v] = a.split("=");
      flags.set(k!, v.join("="));
    } else if (VALUE_FLAGS.has(a)) {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} には値が必要です`);
      flags.set(a, v);
    } else if (a.startsWith("-") && a.length > 1) {
      flags.set(a, true);
    } else {
      positional.push(a);
    }
  }
  return { positional, flags, rest };
}

type Parsed = ReturnType<typeof parseArgs>;

const str = (p: Parsed, k: string) => {
  const v = p.flags.get(k);
  return typeof v === "string" ? v : undefined;
};
const has = (p: Parsed, ...ks: string[]) => ks.some((k) => p.flags.has(k));

function absolutePathFromCwd(p: string) {
  return resolvePath(process.cwd(), expandHome(p));
}

/** この ws をもう一度起動するコマンド（ビルドした単一バイナリなら自分自身、開発中は bun と cli.ts） */
function thisProgram() {
  return Bun.main.startsWith("/$bunfs/") ? [process.execPath] : [process.execPath, Bun.main];
}

async function readStdin() {
  if (process.stdin.isTTY) return "";
  return await new Response(Bun.stdin.stream()).text();
}

async function confirm(question: string) {
  process.stderr.write(`${question} [y/N] `);
  for await (const line of console) return /^y(es)?$/i.test(line.trim());
  return false;
}

async function main(argv: string[]) {
  const [cmd, ...restArgs] = argv;
  if (!cmd || cmd === "-h" || cmd === "--help" || cmd === "help") {
    process.stdout.write(USAGE);
    return 0;
  }
  const p = parseArgs(restArgs);
  const usesDefaultClaudeArgs = COMMANDS_THAT_RUN_CLAUDE.has(cmd) && !has(p, "--no-default-claude-args");
  const { core, nav, prWorktrees, worktrees, changeAmounts } = composeFromEnv(process.env, usesDefaultClaudeArgs ? await readDefaultClaudeArgs(process.env) : []);
  const goOpts = { client: str(p, "--client"), fromApp: has(p, "--from-app") };
  /** path でエージェントを起動する（ws new と ws create で同じ）。--here は今の端末で会話、--attach は agents ウィンドウへ移動、どちらも無ければ起動だけして id と名前を出す */
  const startAgentIn = async (path: string) => {
    const launch = { claudeArgs: p.rest, promptColor: str(p, "--color") };
    if (has(p, "--here")) {
      await nav.startAgentAndTalkHere(path, launch);
    } else if (has(p, "--attach")) {
      await nav.startAgentAndGo(path, launch, goOpts);
    } else {
      const r = await core.startAgent(path, launch);
      process.stdout.write(`${r.id}\t${r.name}\n`);
    }
  };

  switch (cmd) {
    case "list": {
      const view = await nav.view({ allEntries: has(p, "--all") });
      if (has(p, "--json")) process.stdout.write(JSON.stringify(toListJson(view.snap.tree, view.idx, view.snap.usage)) + "\n");
      else process.stdout.write(renderText(view.snap.tree, view.idx, view.snap.usage, !!process.stdout.isTTY) + "\n");
      return 0;
    }
    case "go": {
      const ref = p.positional[0];
      if (!ref) throw new Error("ws go <ref>");
      const steps = await nav.goRef(looksLikePath(ref) ? absolutePathFromCwd(ref) : ref, { ...goOpts, dryRun: has(p, "--dry-run") });
      if (has(p, "--dry-run")) process.stdout.write(JSON.stringify(steps, null, 2) + "\n");
      return 0;
    }
    case "new": {
      await startAgentIn(absolutePathFromCwd(p.positional[0] ?? "."));
      return 0;
    }
    case "create": {
      const branch = p.positional[0];
      if (!branch) throw new Error("ws create <branch> [<worktree>] [--from <rev>] [--no-agent] [--here | --attach] [--client <name> | --from-app] [-- <claude の引数>]");
      const created = await worktrees.create(absolutePathFromCwd(p.positional[1] ?? "."), branch, { from: str(p, "--from") });
      process.stdout.write(worktreeCreatedMessage(created) + "\n");
      if (!has(p, "--no-agent")) await startAgentIn(created.path);
      return 0;
    }
    case "destroy": {
      const path = p.positional[0];
      if (!path) throw new Error("ws destroy <worktree> [--force] [--dry-run]");
      await nav.destroyWorktree(absolutePathFromCwd(path), worktrees, { force: has(p, "--force"), dryRun: has(p, "--dry-run"), report: (line) => process.stdout.write(line + "\n") });
      return 0;
    }
    case "resume": {
      const ref = p.positional[0];
      if (!ref) throw new Error("ws resume <agent> [--no-default-claude-args]");
      const r = await core.resume(ref);
      process.stdout.write(r.resumed ? `resumed ${ref} (${r.claudeSessionId})\n` : `skip ${ref}: ${r.reason}\n`);
      return r.resumed || r.reason !== "not-found" ? 0 : 1;
    }
    case "close": {
      const ref = p.positional[0] ?? ".";
      if (isPaneId(ref)) {
        const closed = await nav.closePane(ref);
        process.stdout.write(`closed ${closed.pane}\n`);
        return 0;
      }
      const r = await nav.closeSessionOf(looksLikePath(ref) ? absolutePathFromCwd(ref) : ref, { stopAgents: has(p, "--stop-agents") });
      for (const id of r.stopped) process.stdout.write(`stopped ${id}\n`);
      process.stdout.write(r.closed ? `closed ${r.session}\n` : `skip ${ref}: ${r.reason}\n`);
      return 0;
    }
    case "stop": {
      const ref = p.positional[0];
      if (!ref) throw new Error("ws stop <agent>");
      const r = await core.stopAgent(ref);
      process.stdout.write(r.stopped ? `stopped ${ref}\n` : `skip ${ref}: ${r.reason}\n`);
      return r.stopped ? 0 : 1;
    }
    case "color": {
      const [ref, color] = p.positional;
      if (!ref || !color) throw new Error("ws color <agent> <色>");
      const r = await core.setPromptColor(ref, color);
      process.stdout.write(r.changed ? `colored ${ref} ${color}\n` : `skip ${ref}: ${r.reason}\n`);
      return r.changed ? 0 : 1;
    }
    case "panes": {
      const pane = str(p, "--pane") ?? process.env.TMUX_PANE;
      if (!pane) throw new Error("--pane '#{pane_id}' を渡してください（tmux の外からは使えません）");
      const maxRaw = str(p, "--max") ?? process.env.WS_PANES_MAX;
      const max = maxRaw ? Number(maxRaw) : 8;
      if (!Number.isInteger(max) || max < 0) throw new Error(`--max（WS_PANES_MAX）には 0 以上の整数を指定してください: ${maxRaw}`);
      const r = await nav.openPanesForWorktreeOf(pane, { includeChildren: has(p, "-a", "--all"), max });
      process.stdout.write(`ws panes: ${r.opened} 開いた / ${r.gathered} 集めた / ${r.alreadyOpen} 表示済み${r.overLimit ? ` / ${r.overLimit} 上限で省略` : ""}\n`);
      return 0;
    }
    case "next": {
      if (p.positional.length) throw new Error("ws next [--prev] [--client <name> | --from-app] [--list]");
      const r = await nav.cycleAgents({
        recordPath: cacheFile("next-last.json"),
        prev: has(p, "--prev"), client: str(p, "--client"), fromApp: goOpts.fromApp, listOnly: has(p, "--list") });
      if (goOpts.fromApp && r.message) process.stderr.write(r.message + "\n");
      if (has(p, "--list")) {
        for (const c of r.candidates) {
          const since = c.agent.statusMs ? new Date(c.agent.statusMs).toISOString() : "-";
          process.stdout.write(`${c.agent.id}\t${c.agent.name}\t${c.agent.status}\t${since}\t${c.workspace}\t${c.worktree}\n`);
        }
      }
      return 0;
    }
    case "step": {
      if (p.positional.length) throw new Error("ws step [--prev] [--pane <pane_id>] [--client <name> | --from-app] [--list]");
      const home = process.env.HOME || homedir();
      const r = await nav.stepRows({
        sharedStatePath: join(process.env.HERDR_APP_HOME || join(home, ".config", "herdr-app"), "shared.json"),
        prev: has(p, "--prev"), pane: str(p, "--pane"), client: str(p, "--client"), fromApp: goOpts.fromApp, listOnly: has(p, "--list") });
      if (goOpts.fromApp && r.message) process.stderr.write(r.message + "\n");
      if (has(p, "--list")) {
        for (const row of r.rows) process.stdout.write(`${itemId(row) === r.current ? "*" : " "}\t${row.kind}\t${row.key}\t${itemLabel(row)}\n`);
      }
      return 0;
    }
    case "hunk": {
      const path = absolutePathFromCwd(p.positional[0] ?? ".");
      if (has(p, "--close")) {
        const r = await nav.closeHunk(path);
        process.stdout.write(r.closed ? `closed ${r.session}:hunk\n` : "skip: hunk ウィンドウはありません\n");
        return 0;
      }
      const source = parseHunkSource({ commit: str(p, "--commit"), pr: str(p, "--pr"), ghCommit: str(p, "--gh-commit"), range: str(p, "--range"), against: str(p, "--against") });
      await nav.openInHunk(path, { source, file: str(p, "--file"), client: str(p, "--client"), fromApp: goOpts.fromApp, sidebar: has(p, "--sidebar"), noFocus: has(p, "--no-focus") });
      return 0;
    }
    case "edit": {
      const file = parseEditFile(str(p, "--file"));
      await nav.openInEditor(absolutePathFromCwd(p.positional[0] ?? "."), { file, client: str(p, "--client"), fromApp: goOpts.fromApp });
      return 0;
    }
    case "pr": {
      const number = p.positional[0];
      if (!number || !/^\d+$/.test(number)) throw new Error("ws pr <number> [<worktree>] [--no-go] [--client <name> | --from-app]");
      const outcome = await prWorktrees.prepare(absolutePathFromCwd(p.positional[1] ?? "."), Number(number));
      process.stdout.write(prWorktreeMessage(outcome) + "\n");
      if (!has(p, "--no-go")) await nav.goRef(outcome.path, goOpts);
      return 0;
    }
    case "changes": {
      if (p.positional.length === 0) throw new Error("ws changes [--json] <worktree>...");
      const amounts = await changeAmounts.of(p.positional.map((path) => absolutePathFromCwd(path)));
      if (has(p, "--json")) process.stdout.write(JSON.stringify(amounts) + "\n");
      else for (const [path, a] of Object.entries(amounts)) process.stdout.write(`${a ? `+${a.added}\t−${a.deleted}` : "-\t-"}\t${path}\n`);
      return 0;
    }
    case "ui": {
      // tmux の popup の中には TMUX_PANE が無い。ペインで動いていれば、移動しても閉じずに残る
      const pane = process.env.TMUX ? process.env.TMUX_PANE : undefined;
      await runUi(nav, { client: str(p, "--client"), residentPane: pane, theme: readAppTheme(), foldedPath: cacheFile("ui-folded.json"), widthPath: sidebarWidthFile, preparePrWorktree: (repository, number) => prWorktrees.prepare(repository, number) });
      if (pane) await nav.sidebar.close(pane);
      return 0;
    }
    case "sidebar": {
      const pane = str(p, "--pane") ?? process.env.TMUX_PANE;
      if (!pane) throw new Error("--pane '#{pane_id}' を渡してください（tmux の外からは使えません）");
      const widthRaw = str(p, "--width");
      const width = widthRaw === undefined ? readSidebarWidth(sidebarWidthFile) : Number(widthRaw);
      if (!Number.isInteger(width) || width < MIN_SIDEBAR_WIDTH) throw new Error(`--width には ${MIN_SIDEBAR_WIDTH} 以上の整数を指定してください: ${widthRaw}`);
      await nav.sidebar.toggle({ paneId: pane, command: [...thisProgram(), "ui"], width });
      return 0;
    }
    case "hook": {
      if (p.positional[0] !== "session-start") throw new Error("ws hook session-start");
      // hook の標準出力は Claude のコンテキストに入るので何も出さず、失敗しても Claude を止めない
      try {
        const r = await core.recordClaudeSessionFromHook(await readStdin(), process.env);
        if (process.env.WS_DEBUG) process.stderr.write(JSON.stringify(r) + "\n");
      } catch (e) {
        process.stderr.write(`ws hook: ${(e as Error).message}\n`);
      }
      return 0;
    }
    case "statusline": {
      const stdin = await readStdin();
      const [r] = await Promise.all([
        core.recordClaudeUsageFromStatusLine(stdin).catch(() => undefined),
        core.recordContextUsageFromStatusLine(stdin, process.env).catch(() => undefined),
        core.recordClaudeSessionFromStatusLine(stdin, process.env).catch(() => undefined),
      ]);
      if (!has(p, "--quiet")) process.stdout.write(usageLine(r?.usage ?? {}, true) + "\n");
      return 0;
    }
    case "prune": {
      const view = await nav.view();
      const sessions = sessionsOfMissingWorktrees(view.snap.tree, view.idx);
      const agents = agentsInMissingWorktrees(view.snap.tree);
      if (sessions.length === 0 && agents.length === 0) {
        process.stdout.write("片付けるものはありません\n");
        return 0;
      }
      for (const s of sessions) process.stdout.write(`tmux session: ${s}\n`);
      for (const a of agents) process.stdout.write(`agent: ${a.id} ${a.name} (${a.alive ? "live" : "finished"})\n`);
      if (has(p, "--dry-run")) return 0;
      await nav.killSessions(sessions);
      if (agents.length > 0 && (has(p, "--yes", "-y") || (await confirm("上のエージェントも終了しますか")))) await core.removeAgents(agents);
      return 0;
    }
    default:
      process.stderr.write(`不明なコマンド: ${cmd}\n\n${USAGE}`);
      return 2;
  }
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (e) => {
    process.stderr.write(`ws: ${(e as Error).message}\n`);
    process.exit(1);
  },
);
