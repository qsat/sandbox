#!/usr/bin/env bash
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
TMP="$(mktemp -d)"
SOCK="ws-e2e-$$"

export HC_BIN="$ROOT/../ws-core/test/fake-hc/hc"
export FAKE_HC_STATE="$TMP/hc.json"
export WS_TMUX_SOCKET="$SOCK"
export GHQ_ROOT="$TMP/ghq"
export GHQ_BIN="ghq-not-installed"
export WS_PANES_MAX=8
# ws next の記録（next-last.json）、ws step が読む mod の共有状態（shared.json）、claude の既定の引数の設定ファイル（config.json）を手元の環境に触れさせない
export XDG_CACHE_HOME="$TMP/cache"
export XDG_CONFIG_HOME="$TMP/config"
export HERDR_APP_HOME="$TMP/herdr-app"
unset TMUX TMUX_PANE CLAUDE_JOB_DIR

ws() { bun "$ROOT/cli.ts" "$@"; }
# -f /dev/null: 利用者の ~/.tmux.conf（prefix が C-Space、hook あり）を読まない。設定は後で tmux/config/tmux.conf だけを source-file する
t() { tmux -f /dev/null -L "$SOCK" "$@"; }
state() { jq -r "$1" "$FAKE_HC_STATE"; }
edit_state() { jq "$1" "$FAKE_HC_STATE" >"$TMP/s" && mv "$TMP/s" "$FAKE_HC_STATE"; }
pass=0
ok() { pass=$((pass + 1)); printf '  \033[32mok\033[0m %s\n' "$1"; }
fail() { printf '  \033[31mNG\033[0m %s\n' "$1" >&2; exit 1; }
check() { if [ "$2" = "$3" ]; then ok "$1"; else fail "$1: expected [$3] got [$2]"; fi; }

# util-linux の script は -c でコマンドを受け取り、BSD（macOS）の script は引数の残りをコマンドとして受け取る
if script -qec true /dev/null >/dev/null 2>&1; then
  in_pty() { script -qec "$1" /dev/null; }
else
  in_pty() { script -q /dev/null sh -c "$1"; }
fi

# ws ui は pty の出力に一覧が出てからキーを送る（固定の sleep だと、起動が遅いとき一覧が出る前のキーが捨てられる）。
# 使い方: ui_drive <出力ファイル> <キー | wait:<出力に現れるのを待つ文字列> | sleep:<秒>>...
# 一覧が出ない・待つ文字列が現れないときは 15 秒で待つのをやめて残りのキー（最後の q）を送るので、止まらず、後続の check が失敗として出る
without_cr() { tr -d '\r' <"$1"; }
out_has() { [ "$(without_cr "$1" | grep -cF -- "$2")" -gt 0 ]; }
wait_out() { for _ in $(seq 150); do out_has "$1" "$2" && return 0; sleep 0.1; done; return 0; }
ui_drive() {
  local out="$1"; shift
  : >"$out"
  {
    trap '' PIPE # ui が先に閉じたあとに送るキーは捨てる
    wait_out "$out" 'feat-auth'
    for item in "$@"; do
      case "$item" in
        wait:*) wait_out "$out" "${item#wait:}" ;;
        sleep:*) sleep "${item#sleep:}" ;;
        *) printf '%s' "$item" 2>/dev/null || true ;;
      esac
    done
  } | in_pty "bun $ROOT/cli.ts ui --client '$CLIENT'" >"$out"
}

cleanup() {
  t kill-server 2>/dev/null || true
  [ -n "${CLIENT_PID:-}" ] && kill "$CLIENT_PID" 2>/dev/null || true
  rm -rf "$TMP"
}
[ -n "${E2E_KEEP_TMP:-}" ] || trap cleanup EXIT

create_repo_and_worktrees_side_by_side_like_gwq() {
  API="$GHQ_ROOT/github.com/o/api"
  FEAT="$GHQ_ROOT/github.com/o/api=feat-auth"
  GONE="$GHQ_ROOT/github.com/o/api=gone"
  mkdir -p "$API"
  git -C "$API" init -q -b main
  git -C "$API" -c user.email=e2e@example.com -c user.name=e2e commit -q --allow-empty -m init
  git -C "$API" worktree add -q -b feat-auth "$FEAT"
  git -C "$API" worktree add -q -b gone "$GONE"
  API="$(cd "$API" && pwd -P)"; FEAT="$(cd "$FEAT" && pwd -P)"; GONE="$(cd "$GONE" && pwd -P)"
}

start_control_mode_client_on_session_api() {
  t new-session -d -s api -c "$API"
  mkfifo "$TMP/client.in"
  (t -C attach -t api <"$TMP/client.in" >/dev/null 2>&1) &
  CLIENT_PID=$!
  exec 9>"$TMP/client.in"
  for _ in $(seq 50); do [ -n "$(t list-clients -F '#{client_name}')" ] && break; sleep 0.1; done
  CLIENT="$(t list-clients -F '#{client_name}' | head -1)"
  [ -n "$CLIENT" ] || fail "tmux クライアントが作れない"
}

client_session() { t list-clients -F '#{client_name} #{client_session}' | awk -v c="$CLIENT" '$1==c{print $2}'; }

create_repo_and_worktrees_side_by_side_like_gwq

echo "list"
check "最初は空" "$(ws list --json | jq '.workspaces | length')" "0"
check "--all で ghq の全エントリ" "$(ws list --json --all | jq '[.workspaces[].worktrees[]] | length')" "3"
check "repo と repo=branch が同じ workspace" "$(ws list --json --all | jq '.workspaces | length')" "1"

start_control_mode_client_on_session_api

echo "new / hook"
out="$(cd "$FEAT/" && ws new)"
check "ws new は <address> <name>" "$out" "$(printf 't1\tapi-feat-auth')"
check "ラベル ws" "$(state '.terminals[0].labels.ws')" "$API"
check "ラベル wt" "$(state '.terminals[0].labels.wt')" "$FEAT"
check "--keep で、待たずに起動" "$(state '[.log[] | select(.[0]=="terminal.run")][0][1] | "\(.keep) \(.wait)"')" "true false"
echo '{"session_id":"sess-1","source":"startup"}' | HC_TERMINAL_ID=t1 ws hook session-start
check "hook がセッションIDを記録" "$(state '.terminals[0].labels["claude.session"]')" "sess-1"
check "hook は core の外では何もしない" "$(echo '{"session_id":"x"}' | ws hook session-start; echo $?)" "0"
check "hook は壊れた入力でも失敗しない" "$(echo 'not json' | HC_TERMINAL_ID=t1 ws hook session-start; echo $?)" "0"

echo "list（core × tmux × git）"
J="$(ws list --json)"
check "worktree 3つ（セッションのある api、エージェントのいる feat、どちらも無い gone も並べる）" "$(jq '[.workspaces[].worktrees[]] | length' <<<"$J")" "3"
check "エージェントは feat に入る" "$(jq -r '.workspaces[0].worktrees[] | select(.agents|length>0) | .path' <<<"$J")" "$FEAT"
check "未 attach" "$(jq '.workspaces[0].worktrees[].agents[] | .tmux.attached' <<<"$J")" "false"

echo "go（agent・セッション無し → 作成・agents ウィンドウ・切り替え）"
ws go t1 --client "$CLIENT"
check "tm 規則のセッション" "$(t list-sessions -F '#{session_name}' | grep -c '^api=feat-auth$')" "1"
check "agents ウィンドウに @ws_agent=t1 のペイン" "$(t list-panes -a -F '#{session_name}:#{window_name} #{@ws_agent}' | grep -c '^api=feat-auth:agents t1$')" "1"
check "クライアントが移動" "$(client_session)" "api=feat-auth"
check "ペインで hc attach が動く" "$(sleep 0.5; t capture-pane -p -t '=api=feat-auth:agents' | grep -c 'attached to t1')" "1"

echo "go（agent・attach 済み → 二重に attach しない）"
ws go t1 --client "$CLIENT"
check "ペインは1つのまま" "$(t list-panes -a -F '#{@ws_agent}' | grep -c '^t1$')" "1"

echo "go（worktree）"
ws go "$API" --client "$CLIENT"
check "api に移動" "$(client_session)" "api"
ws go "$FEAT/" --client "$CLIENT"
check "パス指定でも移動（末尾 / 付き）" "$(client_session)" "api=feat-auth"

echo "resume（claude を失って --keep のシェルに置き換わった状態）"
edit_state '.terminals[0].foreground = {"name":"zsh"}'
check "再開できると判定" "$(ws list --json | jq '.workspaces[0].worktrees[].agents[] | .resumable')" "true"
ws go t1 --client "$CLIENT"
check "go は勝手に再開しない" "$(state '[.log[] | select(.[0]=="terminal.send")] | length')" "0"
check "resume で claude --resume を送る" "$(ws resume t1)" "resumed t1 (sess-1)"
check "送った文" "$(state '[.log[] | select(.[0]=="terminal.send")][0][1].text')" "claude --resume sess-1"
check "再開後は再開の対象でない" "$(ws list --json | jq '.workspaces[0].worktrees[].agents[] | .resumable')" "false"
check "2回目の resume は何もしない" "$(ws resume t1)" "skip t1: running"
check "send は1回だけ" "$(state '[.log[] | select(.[0]=="terminal.send")] | length')" "1"

echo "go --dry-run"
check "計画だけ出す" "$(ws go "$API" --client "$CLIENT" --dry-run | jq -r '.[0].op')" "switchClient"

echo "panes（worktree のエージェントを並べる）"
(cd "$FEAT" && ws new >/dev/null && ws new >/dev/null)
check "重複名は -2, -3" "$(state '[.terminals[].name] | join(",")')" "api-feat-auth,api-feat-auth-2,api-feat-auth-3"
edit_state '.terminals[2].parent = "t1"'
PANE="$(t list-panes -t '=api=feat-auth:agents' -F '#{pane_id}' | head -1)"
ELSEWHERE="$(t new-window -d -P -F '#{pane_id}' -t '=api=feat-auth:' -n other "$HC_BIN attach t2")"
t set-option -p -t "$ELSEWHERE" @ws_agent t2
check "既定は子を含めない。別のウィンドウの会話ペインは集める" "$(ws panes --pane "$PANE")" "ws panes: 0 開いた / 1 集めた / 1 表示済み"
check "集めたペインは agents ウィンドウへ移る（開き直さない）" "$(t display -p -t "$ELSEWHERE" '#{session_name}:#{window_name}') $(t list-panes -a -F '#{@ws_agent}' | grep -c '^t2$')" "api=feat-auth:agents 1"
check "空になったウィンドウは閉じる" "$(t list-windows -t '=api=feat-auth' -F '#{window_name}' | grep -c '^other$' || true)" "0"
check "-a で子も" "$(ws panes -a --pane "$PANE")" "ws panes: 1 開いた / 0 集めた / 2 表示済み"
check "もう開くものは無い" "$(ws panes -a --pane "$PANE")" "ws panes: 0 開いた / 0 集めた / 3 表示済み"
check "agents ウィンドウに3ペイン" "$(t list-panes -t '=api=feat-auth:agents' | wc -l | tr -d ' ')" "3"

echo "new --attach"
BEFORE="$(state '.log | length')"
(cd "$API" && ws new --attach --client "$CLIENT")
check "hc への接続は1本を使い回す" "$(state ".log[$BEFORE:] | map(select(.[0]==\"connect\")) | length")" "1"
check "一覧は名前決めと移動先の木の2回だけ（起動後に引き直さない）" "$(state ".log[$BEFORE:] | map(select(.[0]==\"terminal.list\")) | length")" "2"
check "起動して会話ペインへ" "$(client_session)" "api"
check "api の agents ウィンドウに t4" "$(t list-panes -a -F '#{session_name}:#{window_name} #{@ws_agent}' | grep -c '^api:agents t4$')" "1"

echo "prune（ディレクトリごと消された worktree）"
(cd "$GONE" && ws new >/dev/null)
ws go "$GONE" --client "$CLIENT"
ws go "$API" --client "$CLIENT"
rm -rf "$GONE"
P="$(ws prune --dry-run)"
check "場所消失のセッションを挙げる" "$(grep -c '^tmux session: api=gone$' <<<"$P")" "1"
check "場所消失のエージェントを挙げる" "$(grep -c '^agent: t5 ' <<<"$P")" "1"
check "場所消失と表示" "$(ws list --json | jq '[.workspaces[].worktrees[] | select(.exists==false)] | length')" "1"
ws prune --yes >/dev/null
check "セッションを閉じた" "$(t list-sessions -F '#{session_name}' | grep -c '^api=gone$' || true)" "0"
check "エージェントを終了・削除" "$(state '[.terminals[] | select(.address=="t5")] | length')" "0"

echo "stop（エージェントを止めて一覧から消す）"
check "止めた" "$(ws stop t4)" "stopped t4"
check "herdr-core から消えた" "$(state '[.terminals[] | select(.address=="t4")] | length')" "0"
check "無いものは止めない" "$(ws stop t4 || true)" "skip t4: not-found"
BY_NAME="$(ws new "$FEAT")"
BY_NAME_ID="${BY_NAME%%$'\t'*}"; BY_NAME_NAME="${BY_NAME##*$'\t'}"
check "名前でも止められる（ws go・ws resume と同じ指し方）" "$(ws stop "$BY_NAME_NAME")" "stopped $BY_NAME_NAME"
check "名前で止めたものが herdr-core から消えた" "$(state "[.terminals[] | select(.address==\"$BY_NAME_ID\")] | length")" "0"

echo "create（worktree を作ってエージェントを起動する）/ destroy（エージェント・worktree・tmux セッションを片付ける）"
NEW="$(dirname "$API")/api=feat-new"
CREATED="$(ws create feat-new "$API")"
NEW_ID="$(tail -1 <<<"$CREATED" | cut -f1)"
check "本体の横に worktree を作る" "$(git -C "$NEW" rev-parse --abbrev-ref HEAD)" "feat-new"
check "1 行目に作った場所を出す" "$(head -1 <<<"$CREATED")" "worktree を作りました（feat-new。HEAD から分けた）: $NEW"
check "その worktree でエージェントを起動する" "$(state ".terminals[] | select(.address==\"$NEW_ID\") | .labels.wt")" "$NEW"
check "同じブランチは 2 度作れない" "$(ws create feat-new "$API" 2>&1 | grep -c '既にあります')" "1"
check "--no-agent はエージェントを起動しない" "$(ws create feat-plain "$API" --no-agent | wc -l | tr -d ' ')" "1"
t new-session -d -s api=feat-new -c "$NEW"
echo x >"$NEW/untracked.txt"
check "追跡されていないファイルがあれば断る" "$(ws destroy "$NEW" 2>&1 | grep -c '消しません（消すなら --force）')" "1"
check "断ったときはエージェントを止めない" "$(state ".terminals[] | select(.address==\"$NEW_ID\") | .state")" "live"
check "--dry-run は、することを出すだけ" "$(ws destroy "$NEW" --force --dry-run | cut -d: -f1 | paste -sd, -)" "止めるエージェント,消す worktree,消すブランチ（マージ済みのときだけ）,閉じる tmux セッション"
check "--dry-run は何も消さない" "$([ -d "$NEW" ] && state ".terminals[] | select(.address==\"$NEW_ID\") | .state")" "live"
check "本体の worktree は --force でも消せない" "$(ws destroy "$API" --force 2>&1 | grep -c '本体の worktree は消せません')" "1"
check "その worktree のエージェント自身からは消せない" "$(HC_TERMINAL_ID="$NEW_ID" ws destroy "$NEW" --force 2>&1 | grep -c 'エージェント自身からは消せません')" "1"
ws destroy "$NEW" --force >/dev/null
check "worktree が消える" "$([ -e "$NEW" ] && echo 残っている || echo 消えた)" "消えた"
check "エージェントを止めて herdr-core から消す" "$(state "[.terminals[] | select(.address==\"$NEW_ID\")] | length")" "0"
check "tmux セッションを閉じる" "$(t list-sessions -F '#{session_name}' | grep -c '^api=feat-new$' || true)" "0"
check "マージ済みのブランチを消す" "$(git -C "$API" branch --list feat-new)" ""
check "エージェントも tmux セッションも無い worktree も消せる" "$(ws destroy "$(dirname "$API")/api=feat-plain" | head -1)" "worktree を消しました: $(dirname "$API")/api=feat-plain"

echo "herdr-core につながらないとき"
cat >"$TMP/hc-down" <<'SH'
#!/bin/sh
echo "error: herdr-core is not running" >&2
exit 1
SH
chmod +x "$TMP/hc-down"
check "hc connect が出した理由を失敗の文に添える" "$(HC_BIN="$TMP/hc-down" ws list 2>&1 || true)" "ws: hc connect closed: error: herdr-core is not running"
check "ws panes の --max は 0 以上の整数だけ" "$(ws panes --pane %0 --max abc 2>&1 || true)" "ws: --max（WS_PANES_MAX）には 0 以上の整数を指定してください: abc"

echo "statusline（Claude Code の rate_limits を herdr-core に記録して表示）"
NOW="$(date +%s)"
IN_2H30M=$((NOW + 2 * 3600 + 30 * 60 + 30))
IN_3D5H30M=$((NOW + 3 * 86400 + 5 * 3600 + 30 * 60 + 30))
status_line_json() { printf '{"rate_limits":{"five_hour":{"used_percentage":%s,"resets_at":%s},"seven_day":{"used_percentage":41.2,"resets_at":%s}}}' "$1" "$IN_2H30M" "$IN_3D5H30M"; }
without_color() { sed 's/\x1b\[[0-9;]*m//g'; }
OUT="$(status_line_json 23.5 | ws statusline | without_color)"
check "消費した % とリセットまでの残り時間（5時間枠 → 週、週は分なし）" "$(without_color <<<"$OUT")" "24% 0d 2h 30m 41% 3d 5h"
check "herdr-core の doc（claude-usage）に記録" "$(state '.docs["claude-usage"].value.fiveHour.usedPercentage')" "23.5"
check "ws list --json に usage" "$(ws list --json | jq '.usage.sevenDay.usedPercentage')" "41.2"
check "ws list の先頭行に出す" "$(ws list | head -1 | without_color)" "24% 0d 2h 30m 41% 3d 5h"
status_line_json 23.5 | ws statusline >/dev/null
check "同じ値なら書き直さない" "$(state '.docs["claude-usage"].version')" "1"
status_line_json 30 | ws statusline >/dev/null
check "変わったら書く" "$(state '.docs["claude-usage"].version')" "2"
check "--quiet は記録だけで何も出さない" "$(status_line_json 31 | ws statusline --quiet)" ""
check "rate_limits が無い入力（API アカウントなど）でも失敗しない" "$(echo '{}' | ws statusline >/dev/null; echo $?)" "0"
printf '{"context_window":{"used_percentage":41.6}}' | HC_TERMINAL_ID=t1 ws statusline --quiet
check "context 使用率を自分の端末のラベルに記録（整数）" "$(state '.terminals[] | select(.address=="t1") | .labels["claude.context"]')" "42"
check "ws list --json のエージェントに contextUsedPercentage" "$(ws list --json | jq '[.workspaces[].worktrees[].agents[] | select(.id=="t1") | .contextUsedPercentage][0]')" "42"
check "一覧のエージェントの行に ctx 42%" "$(ws list | without_color | grep -c 'ctx 42%')" "1"

echo "list（テキスト）"
ws list

echo "next（注意が要るエージェントを巡回する）"
client_agent() { t display-message -p -c "$CLIENT" '#{@ws_agent}'; }
set_status() { edit_state "(.terminals[] | select(.address==\"$1\") | .status) = {state: \"$2\"}"; }
check "working だけなら列は空" "$(ws next --list | wc -l | tr -d ' ')" "0"
set_status t1 blocked; set_status t2 idle
check "列は blocked → idle の順" "$(ws next --list | cut -f1 | tr '\n' ' ')" "t1 t2 "
ws next --client "$CLIENT"
check "列の先頭（blocked）の会話ペインへ移る" "$(client_agent)" "t1"
ws next --client "$CLIENT"
check "続けて押すと次へ進む" "$(client_agent)" "t2"
set_status t1 working; set_status t2 working; set_status t3 blocked
ws next --client "$CLIENT"
check "前回の列のエージェントが全員外れても、今の列のエージェントへ移る" "$(client_agent)" "t3"

echo "step（サイドバーの並び順で移る）"
current_row() { ws step --list --client "$CLIENT" | awk -F'\t' '$1=="*"{print $2":"$3}'; }
ROWS="$(ws step --list --client "$CLIENT")"
check "移る先はエージェントとペインの行だけ" "$(cut -f2 <<<"$ROWS" | sort -u | tr '\n' ' ')" "agent pane "
check "今いる行（t3 の会話ペイン）に印が付く" "$(current_row)" "agent:t3"
BELOW="$(awk -F'\t' 'found{print $2":"$3; exit} $1=="*"{found=1}' <<<"$ROWS")"
[ -n "$BELOW" ] || BELOW="$(head -1 <<<"$ROWS" | awk -F'\t' '{print $2":"$3}')"
ws step --client "$CLIENT"
check "1 つ下の行へ移る（端なら先頭へ回る）" "$(current_row)" "$BELOW"
ws step --prev --client "$CLIENT"
check "--prev で 1 つ上の行へ戻る" "$(current_row)" "agent:t3"
set_status t3 working

echo "ui（pty で開いてキー操作）"
ws go "$API" --client "$CLIENT"
UI="$TMP/ui.out"
# Enter のあとに q も送る: Enter が効かなくても ui が閉じ、止まらずに次の check の失敗として出る
ui_drive "$UI" p wait:api-feat-auth /feat-auth $'\r' sleep:1 q
check "p の詳しい表示に、エージェントの名前が出る" "$(out_has "$UI" 'api-feat-auth' && echo 1 || echo 0)" "1"
check "絞り込んで Enter → そこへ移動して閉じる" "$(client_session)" "api=feat-auth"
UI_EXIT=0
ui_drive "$UI" jjq || UI_EXIT=$?
check "q で閉じる" "exit=$UI_EXIT" "exit=0"
UNLISTED="$GHQ_ROOT/github.com/o/unlisted"
git init -q -b main "$UNLISTED"
git init -q -b main "$GHQ_ROOT/github.com/o/not-chosen"
ui_drive "$UI" /unlisted $'\r' sleep:1 q $'\e' sleep:0.2 q
check "/ では、一覧に出ていないリポジトリは見つからない" "$(t has-session -t =unlisted 2>/dev/null && echo 1 || echo 0)" "0"
BEFORE_ADDING="$(client_session)"
ui_drive "$UI" + 'wait:Type to search ghq' unlisted sleep:0.5 $'\r' 'wait:Added: unlisted' sleep:0.5 q
check "+ で探して Enter を押すと、画面を移さずに一覧に加える" "$(client_session) $(ws list --json | jq -r '[.workspaces[].worktrees[].path | select(endswith("/unlisted"))] | length')" "$BEFORE_ADDING 1"
check "選ばなかったリポジトリは、一覧に出さない" "$(out_has "$UI" not-chosen && echo shown || echo hidden)" "hidden"
ui_drive "$UI" GKx 'wait:Remove unlisted?' n sleep:0.5 q
check "リポジトリ名の行で x のあと y 以外を押すと消さない" "$(t has-session -t =unlisted 2>/dev/null && echo 1 || echo 0)" "1"
ui_drive "$UI" GKx 'wait:Remove unlisted?' y 'wait:Removed: unlisted' q
check "x と y で一覧から消え、ファイルは残る" "$(ws list --json | jq -r '[.workspaces[].worktrees[].path | select(endswith("/unlisted"))] | length') $([ -d "$UNLISTED/.git" ] && echo kept)" "0 kept"

echo "ui の d（変更とコミット）"
echo staged > "$FEAT/e2e-staged.txt"; git -C "$FEAT" add e2e-staged.txt; echo new > "$FEAT/e2e-new.txt"
git -C "$FEAT" -c user.name=t -c user.email=t@example.com commit -q -m "e2e-commit"
echo staged2 > "$FEAT/e2e-index.txt"; git -C "$FEAT" add e2e-index.txt
ws go "$FEAT" --client "$CLIENT"
ui_drive "$UI" d wait:e2e-commit G $'\r' wait:e2e-staged.txt $'\e' sleep:0.2 q
for word in "Uncommitted changes" Commits e2e-index.txt e2e-new.txt e2e-commit; do
  check "変更とコミットに $word が出る" "$(out_has "$UI" "$word" && echo 1 || echo 0)" "1"
done
check "コミットで Enter を押すと、変わったファイルが並ぶ" "$(out_has "$UI" 'e2e-staged.txt' && echo 1 || echo 0)" "1"
git -C "$FEAT" reset -q --hard HEAD~1; rm -f "$FEAT/e2e-new.txt"

echo "sidebar（一覧を常設のペインに出す）"
API_PANE="$(t list-panes -s -t '=api:' -F '#{pane_id} #{@ws_agent}' | awk '!$2{print $1; exit}')" # 会話でないペイン
ws go "$API_PANE" --client "$CLIENT"
API_WINDOW="$(t display-message -p -t "$API_PANE" '#{window_id}')"
t split-window -h -d -t "$API_PANE" # 並びが元に戻ることを見るため、2 ペインにしておく
LAYOUT="$(t display-message -p -t "$API_WINDOW" '#{window_layout}')"
side_pane() { t list-panes -a -F '#{pane_id} #{@ws_sidebar}' | awk '$2{print $1}'; }
side_window() { t display-message -p -t "$(side_pane)" '#{window_id}' 2>/dev/null || true; }
client_at() { t list-clients -F '#{client_name} '"$1" | awk -v c="$CLIENT" '$1==c{print $2}'; }
# 条件が成り立つまで待つ（最大 5 秒）。成り立たなければ、続く check が失敗として出る
until_ok() { for _ in $(seq 50); do "$@" && return 0; sleep 0.1; done; return 0; }
side_shows() { t capture-pane -p -t "$(side_pane)" | grep -qF -- "$1"; }
side_followed() { [ "$(client_session)" = "$1" ] && [ "$(side_window)" = "$(client_at '#{window_id}')" ]; }
ws sidebar --pane "$API_PANE"
SIDE="$(side_pane)"
check "左端に、高さいっぱいで開いてフォーカスを移す" "$(t display-message -p -t "$SIDE" '#{pane_left} #{==:#{pane_height},#{window_height}} #{pane_active}')" "0 1 1"
check "サイドバーはペインの一覧に出さない" "$(ws list --json | jq --arg p "$SIDE" '[.workspaces[].worktrees[].tmux.panes[] | select(.paneId==$p)] | length')" "0"
check "サイドバーにいる間も、今いる行は直前のペイン" "$(current_row)" "pane:$API_PANE"
until_ok side_shows 'feat-auth'
t send-keys -t "$SIDE" g Enter
side_hides() { ! side_shows "$1"; }
until_ok side_hides 'feat-auth'
check "リポジトリ名の行で Enter を押すと、worktree を畳む" "$(side_shows 'feat-auth' && echo shown || echo hidden)" "hidden"
t send-keys -t "$SIDE" q
side_closed() { [ -z "$(side_pane)" ]; }
until_ok side_closed
ws sidebar --pane "$API_PANE"
SIDE="$(side_pane)"
until_ok side_shows 'worktrees'
check "閉じて開き直しても、畳んだまま" "$(side_shows 'worktrees' && ! side_shows 'feat-auth' && echo folded)" "folded"
t send-keys -t "$SIDE" g Enter
until_ok side_shows 'feat-auth'
check "もう一度 Enter を押すと、開く" "$(side_shows 'feat-auth' && echo shown || echo hidden)" "shown"
ws sidebar --pane "$SIDE"
check "サイドバーの中で呼ぶと、出したまま元のペインへ戻る" "$(client_at '#{pane_id}') $(side_pane)" "$API_PANE $SIDE"
ws sidebar --pane "$API_PANE"
check "もう一度呼ぶと、開き直さずそこへ移る" "$(client_at '#{pane_id}')" "$SIDE"
side_view() { t capture-pane -p -t "$SIDE"; }
check "worktree を 1 行にまとめ、エージェントのタイトルは一覧に並べない" "$(side_view | grep -c 'feat-auth')" "1"
t send-keys -t "$SIDE" / feat-auth Enter
until_ok side_followed api=feat-auth
check "Enter で移っても閉じず、移った先についてくる" "$(client_session) $(side_pane) $(side_window)" "api=feat-auth $SIDE $(client_at '#{window_id}')"
check "フォーカスは本体のペインに置く" "$([ "$(client_at '#{pane_id}')" != "$SIDE" ] && echo yes)" "yes"
sleep 0.3
check "離れたウィンドウは、元の並びに戻る" "$(t display-message -p -t "$API_WINDOW" '#{window_layout}')" "$LAYOUT"
ws go "$API" --client "$CLIENT"
check "ws go での移動にもついてくる" "$(side_window)" "$API_WINDOW"
side_with_client() { [ "$(side_window)" = "$(client_at '#{window_id}')" ]; }
t switch-client -c "$CLIENT" -t '=api=feat-auth'
until_ok side_with_client
check "tmux の操作でセッションを変えても、同じ左端に出続ける" "$(client_session) $(side_window) $(t display-message -p -t "$SIDE" '#{pane_left}')" "api=feat-auth $(client_at '#{window_id}') 0"
t switch-client -c "$CLIENT" -t '=api'
until_ok side_with_client
TEMP_PANE="$(t new-window -P -F '#{pane_id}' -t '=api:' cat)"
until_ok side_with_client
check "新しいウィンドウにもついてくる" "$(side_window)" "$(t display-message -p -t "$TEMP_PANE" '#{window_id}')"
t kill-pane -t "$TEMP_PANE"
for _ in $(seq 50); do [ "$(side_window)" = "$API_WINDOW" ] && break; sleep 0.1; done
check "本体のペインが終わると、前のウィンドウへ移る（サイドバーだけのウィンドウを残さない）" "$(client_at '#{window_id}') $(side_window)" "$API_WINDOW $API_WINDOW"
sleep 0.3
t send-keys -t "$SIDE" Escape q
for _ in $(seq 50); do [ -z "$(side_pane)" ] && break; sleep 0.1; done
check "q で閉じ、元の並びに戻る" "$(side_pane)|$(t display-message -p -t "$API_WINDOW" '#{window_layout}')" "|$LAYOUT"
RESIZED="$(t new-session -d -P -F '#{window_id}' -s resized -x 100 -y 40 cat)"
ws sidebar --pane "$(t display-message -p -t "$RESIZED" '#{pane_id}')"
RESIZED_SIDE="$(side_pane)"
t resize-window -t "$RESIZED" -x 180 -y 40
until_ok side_shows 'feat-auth'
t send-keys -t "$RESIZED_SIDE" q
for _ in $(seq 50); do [ -z "$(side_pane)" ] && break; sleep 0.1; done
check "出ている間にウィンドウが広がったら、閉じたあと本体のペインが端まで広がる" "$(t display-message -p -t "$RESIZED" '#{window_panes} #{window_width} #{pane_width}')" "1 180 180"
RESIZED_PANE="$(t display-message -p -t "$RESIZED" '#{pane_id}')"
ws sidebar --pane "$RESIZED_PANE"
until_ok side_shows 'feat-auth'
sleep 1 # 開いたときの幅を、サイドバーが一度見てから変える
t resize-pane -t "$(side_pane)" -x 47
width_saved() { [ "$(cat "$XDG_CACHE_HOME/herdr-tools/sidebar-width.json" 2>/dev/null)" = "$1" ]; }
until_ok width_saved 47
t send-keys -t "$(side_pane)" q
until_ok side_closed
ws sidebar --pane "$RESIZED_PANE"
check "手で変えた幅は、閉じて開き直しても残る" "$(t display-message -p -t "$(side_pane)" '#{pane_width}')" "47"
until_ok side_shows 'feat-auth'
t send-keys -t "$(side_pane)" q
until_ok side_closed
t kill-session -t '=resized'
check "--width は 20 以上の整数だけ" "$(ws sidebar --pane "$API_PANE" --width 5 2>&1 || true)" "ws: --width には 20 以上の整数を指定してください: 5"

echo "close（tmux セッションを閉じる。エージェントは止めない）"
has_session() { if t has-session -t "=$1" 2>/dev/null; then echo yes; else echo no; fi; }
ws go "$FEAT" --client "$CLIENT" # 閉じるセッションを見ていると、クライアントごと切り離される
check "閉じる前は api のセッションがある" "$(has_session api)" "yes"
# 並びは木の順で固定なので、先頭はリポジトリ名の行、その次が本体（main）の worktree
ui_drive "$UI" gjxn sleep:1 q
check "一覧で x のあと y 以外を押すと閉じない" "$(has_session api)" "yes"
ui_drive "$UI" gjxy 'wait:Closed: api' q
check "一覧で x → y で閉じる" "$(has_session api)" "no"
check "閉じたことを一覧に出す" "$(out_has "$UI" 'Closed: api' && echo 1 || echo 0)" "1"
check "セッションが無ければ何もしない" "$(ws close "$API")" "skip $API: no-session"
ws go "$API" --client "$CLIENT"
check "ws close で worktree のセッションを閉じる" "$(ws close "$FEAT")" "closed api=feat-auth"
check "api=feat-auth のセッションが消えた" "$(has_session api=feat-auth)" "no"
check "エージェントは herdr-core に残る" "$(state '[.terminals[] | select(.state=="live")] | length > 0')" "true"

echo "ui の s（エージェントを止めて一覧から消す）"
terminal_count() { state '[.terminals[]] | length'; }
BEFORE="$(terminal_count)"
# 絞り込みを Esc で解いても、選んだ行はそのまま残る
ui_drive "$UI" /api-feat-auth $'\e' sleep:0.2 sn sleep:1 q
check "一覧で s のあと y 以外を押すと止めない" "$(terminal_count)" "$BEFORE"
ui_drive "$UI" /api-feat-auth $'\e' sleep:0.2 sy 'wait:Stopped' q
check "一覧で s → y で止めて herdr-core から消す" "$(terminal_count)" "$((BEFORE - 1))"
check "止めたことを一覧に出す" "$(out_has "$UI" 'Stopped' && echo 1 || echo 0)" "1"

echo "new --here（今のペインで会話する）"
HERE_PANE="$(t new-window -d -P -F '#{pane_id}' -t '=api:' -c "$FEAT")"
pane_agent() { t show-options -p -t "$HERE_PANE" -v @ws_agent 2>/dev/null || true; }
t send-keys -t "$HERE_PANE" "bun $ROOT/cli.ts new --here" Enter
for _ in $(seq 100); do [ -n "$(pane_agent)" ] && break; sleep 0.1; done
HERE_ID="$(pane_agent)"
check "今のペインに会話の印（@ws_agent）を付ける" "$([ -n "$HERE_ID" ] && echo yes)" "yes"
check "今の worktree で herdr-core に起動" "$(state ".terminals[] | select(.address==\"$HERE_ID\") | .labels.wt")" "$FEAT"
sleep 0.5
check "今のペインで hc attach" "$(t capture-pane -p -t "$HERE_PANE" | grep -c "attached to $HERE_ID")" "1"
check "一覧では会話中" "$(ws list --json | jq -r --arg id "$HERE_ID" '.workspaces[].worktrees[].agents[] | select(.id==$id) | .tmux.attached')" "true"
t send-keys -t "$HERE_PANE" C-c
sleep 0.3
check "Ctrl+C は claude に届き、会話は続く" "$(pane_agent)" "$HERE_ID"

echo "prefix C-\\（会話中のペインから抜ける）"
t source-file "$ROOT/../tmux/config/tmux.conf"
focus_pane() { t select-window -t "$1"; t select-pane -t "$1"; t switch-client -c "$CLIENT" -t "$1"; }
focus_pane "$HERE_PANE"
t send-keys -K -c "$CLIENT" C-b 'C-\'
for _ in $(seq 50); do [ -z "$(pane_agent)" ] && break; sleep 0.1; done
check "抜けて印を外し、エージェントは動き続ける" "$(pane_agent)|$(state ".terminals[] | select(.address==\"$HERE_ID\") | .state")" "|live"
sleep 0.3
check "ペインは元のシェルに戻る（ws が終わる）" "$(t display -p -t "$HERE_PANE" '#{pane_current_command}' | grep -cv '^bun$')" "1"
PLAIN_PANE="$(t new-window -d -P -F '#{pane_id}' -t '=api:' 'cat -v')"
focus_pane "$PLAIN_PANE"
t send-keys -K -c "$CLIENT" C-b 'C-\'
sleep 0.3
check "会話中でないペインには送らない（SIGQUIT でプログラムを落とさない）" "$(t display -p -t "$PLAIN_PANE" '#{pane_id} #{pane_current_command}')" "$PLAIN_PANE cat"

echo "hunk --sidebar（ファイルツリーを出して開く。出していない hunk は 1 度だけ起動し直す）"
if command -v hunk >/dev/null 2>&1; then
  hunk_pane_pid() { t list-panes -t '=api=feat-auth:hunk' -F '#{pane_pid}' 2>/dev/null | head -1; }
  hunk_sidebar_mark() { t show-options -w -q -v -t '=api=feat-auth:hunk' @ws_hunk_sidebar 2>/dev/null || true; }
  wait_hunk_session() { for _ in $(seq 50); do hunk session get --repo "$FEAT" --json >/dev/null 2>&1 && return 0; sleep 0.2; done; return 0; }
  ws go "$API" --client "$CLIENT"
  ws hunk "$FEAT" --commit HEAD --client "$CLIENT"
  wait_hunk_session
  PLAIN_PID="$(hunk_pane_pid)"
  check "--sidebar が無ければ、印を付けずに起動する" "$(hunk_sidebar_mark)" ""
  check "クライアントが hunk ウィンドウへ移る" "$(t display -p -c "$CLIENT" '#{session_name}:#{window_name}')" "api=feat-auth:hunk"
  ws hunk "$FEAT" --commit HEAD --sidebar --client "$CLIENT"
  wait_hunk_session
  SIDE_PID="$(hunk_pane_pid)"
  check "ファイルツリーなしで起動した hunk は、--sidebar で起動し直す" "$([ -n "$SIDE_PID" ] && [ "$SIDE_PID" != "$PLAIN_PID" ] && echo 起動し直した)" "起動し直した"
  check "起動し直したウィンドウに印を付ける" "$(hunk_sidebar_mark)" "1"
  ws hunk "$FEAT" --sidebar --client "$CLIENT"
  check "印があれば起動し直さず、中身を入れ替える" "$(hunk_pane_pid)" "$SIDE_PID"
  check "入れ替えた中身は未コミットの変更（hunk diff。hunk の inputKind は show から vcs に変わる）" "$(hunk session get --repo "$FEAT" --json | jq -r '.session.inputKind // .inputKind')" "vcs"
  check "--close は hunk ウィンドウを閉じる" "$(ws hunk "$FEAT" --close)" "closed api=feat-auth:hunk"
  check "hunk ウィンドウが消える" "$(t list-windows -t '=api=feat-auth' -F '#{window_name}' | grep -c '^hunk$' || true)" "0"
  check "hunk ウィンドウが無ければ何もしない" "$(ws hunk "$FEAT" --close)" "skip: hunk ウィンドウはありません"
else
  echo "  (hunk が無いので省略)"
fi

echo "edit（セッションごとに 1 つの nvim を使い回す）"
if command -v nvim >/dev/null 2>&1; then
  # nvim のソケットを置く ~/.cache を、利用者のものにしない。unix ソケットのパスは短くしないと --listen できないので /tmp の下に作る
  export HOME="$(mktemp -d /tmp/wse.XXXXXX)"
  trap 'rm -rf "$HOME"; cleanup' EXIT
  t set-environment -g EDITOR nvim
  echo a >"$FEAT/a.txt"; echo b >"$FEAT/b.txt"
  edit_windows() { t list-windows -t '=api=feat-auth' -F '#{window_name}' 2>/dev/null | grep -c '^edit' || true; }
  nvim_buffers() { nvim --server "$HOME"/.cache/herdr-tools/nvim/*.sock --remote-expr 'join(map(getbufinfo({"buflisted":1}), "fnamemodify(v:val.name, \":t\")"), ",")' 2>/dev/null || true; }
  ws edit "$FEAT" --file a.txt --client "$CLIENT"
  check "初めて開くと edit ウィンドウが 1 つできる" "$(edit_windows)" "1"
  check "クライアントが移る" "$(client_session)" "api=feat-auth"
  for _ in $(seq 50); do [ "$(nvim_buffers)" = "a.txt" ] && break; sleep 0.1; done
  check "nvim --listen でファイルを開いた" "$(nvim_buffers)" "a.txt"
  ws edit "$FEAT" --file b.txt --client "$CLIENT"
  check "2 つ目のファイルでもウィンドウは増えない" "$(edit_windows)" "1"
  check "同じ nvim が 2 つ目のファイルを開いた" "$(nvim_buffers)" "a.txt,b.txt"
  nvim --server "$HOME"/.cache/herdr-tools/nvim/*.sock --remote-send '<Esc>:qa!<CR>' >/dev/null 2>&1 || true
  # nvim は $XDG_CACHE_HOME/nvim（$TMP の下）に書く。終わりきる前に後片付けの rm -rf を始めると、消している間に
  # ファイルが増えて rm が失敗する（Directory not empty）。nvim が終わってソケットが消えるまで待つ
  for _ in $(seq 50); do ls "$HOME"/.cache/herdr-tools/nvim/*.sock >/dev/null 2>&1 || break; sleep 0.1; done
else
  echo "  (nvim が無いので省略)"
fi

echo "claude の既定の引数（設定ファイルの claudeArgs）"
last_run_argv() { state '[.log[] | select(.[0]=="terminal.run")][-1][1].argv | join(" ")'; }
last_sent_text() { state '[.log[] | select(.[0]=="terminal.send")][-1][1].text'; }
mkdir -p "$XDG_CONFIG_HOME/herdr-tools"
echo '{ "claudeArgs": ["--permission-mode", "bypassPermissions"] }' >"$XDG_CONFIG_HOME/herdr-tools/config.json"
WITH_DEFAULTS="$(ws new "$FEAT" -- --model x | cut -f1)"
check "ws new は既定の引数、-- の後ろの引数の順で渡す" "$(last_run_argv)" "claude --permission-mode bypassPermissions --model x"
echo '{"session_id":"sess-defaults"}' | HC_TERMINAL_ID="$WITH_DEFAULTS" ws hook session-start
edit_state "(.terminals[] | select(.address==\"$WITH_DEFAULTS\") | .foreground) = {\"name\":\"zsh\"}"
check "ws resume も既定の引数を渡す" "$(ws resume "$WITH_DEFAULTS" >/dev/null; last_sent_text)" "claude --resume sess-defaults --permission-mode bypassPermissions"
ws stop "$WITH_DEFAULTS" >/dev/null
WITHOUT_DEFAULTS="$(ws new "$FEAT" --no-default-claude-args -- --model x | cut -f1)"
check "--no-default-claude-args は既定の引数を渡さない" "$(last_run_argv)" "claude --model x"
ws stop "$WITHOUT_DEFAULTS" >/dev/null
echo '{ "claudeArgs": "--permission-mode bypassPermissions" }' >"$XDG_CONFIG_HOME/herdr-tools/config.json"
check "設定ファイルの書き方が誤りなら起動しない" "$(ws new "$FEAT" 2>&1 | grep -c 'claudeArgs は文字列の配列で')" "1"
check "設定ファイルが誤りでも hook は失敗しない" "$(echo '{"session_id":"x"}' | ws hook session-start; echo $?)" "0"
rm "$XDG_CONFIG_HOME/herdr-tools/config.json"

echo "ui のリポジトリ名の行の x（エージェントを止めて一覧から消す）"
REMOVED_AGENT="$(ws new "$UNLISTED" | cut -f1)"
KEPT_AGENT="$(ws new "$FEAT" | cut -f1)"
agent_ids() { ws list --json | jq -r '.workspaces[].worktrees[].agents[].id'; }
listed() { agent_ids | grep -qx "$1" && echo yes || echo no; }
check "消す前は、両方のエージェントが一覧にある" "$(listed "$REMOVED_AGENT") $(listed "$KEPT_AGENT")" "yes yes"
ui_drive "$UI" GKx 'wait:Will stop 1 agent' y 'wait:Removed: unlisted' q
check "そのリポジトリのエージェントだけを止め、ほかのリポジトリのものは残す" "$(listed "$REMOVED_AGENT") $(listed "$KEPT_AGENT")" "no yes"
ws stop "$KEPT_AGENT" >/dev/null

echo "ui の P（プルリクエストの一覧）"
cat >"$TMP/gh" <<GH
#!/bin/sh
echo "\$@" >>"$TMP/gh-calls"
case "\$*" in
  "pr list"*) echo '[{"number":15,"title":"newer","state":"OPEN","headRefName":"x","baseRefName":"main","updatedAt":"2026-02-02T00:00:00Z"},{"number":12,"title":"older","state":"OPEN","headRefName":"feat-auth","baseRefName":"main","updatedAt":"2026-01-01T00:00:00Z"}]' ;;
  "pr view 12 --json"*) echo '{"number":12,"headRefName":"feat-auth","isCrossRepository":false}' ;;
esac
GH
chmod +x "$TMP/gh"
git init -q --bare "$TMP/origin.git"
git -C "$API" remote add origin "$TMP/origin.git"
git -C "$API" push -q origin main feat-auth
ws go "$API" --client "$CLIENT"
GH_BIN="$TMP/gh" ui_drive "$UI" P 'wait:#12' j $'\r' 'wait:Opened PR #12' /newer $'\r' 'wait:Opened PR #15' q $'\e' $'\e' sleep:0.2 q
check "選んだもの・絞り込んだものを Enter でブラウザーに開き、一覧は出たまま" "$(grep -- --web "$TMP/gh-calls" | tr '\n' ' ')" "pr view 12 --web pr view 15 --web "
GH_BIN="$TMP/gh" ui_drive "$UI" P 'wait:#12' jw sleep:2 q
check "w でそのブランチの worktree へ移る" "$(client_session)" "api=feat-auth"

echo
echo "E2E: $pass checks passed"
