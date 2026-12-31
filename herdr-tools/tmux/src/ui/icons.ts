/**
 * 一覧に出す Nerd Font のアイコン（Devicons など）。どれも半角 1 桁。
 * 字形は 1 桁より広く、後ろが空白ならそこへはみ出して描かれるので、文字との間は 2 桁あける。字形で書くと読めないので、コードポイントで書く
 */
export const ICON = {
  branch: "\ue0a0",
  pullRequest: "\uf407",
  resume: "\uf01e",
  search: "\uf002",
  terminal: "\uf489",
  ellipsis: "\uf141",
  child: "\uf149",
  finished: "\uf00d",
  folded: "\uf054",
};

/**
 * 状態の印。utils の statusIcon（▲ ● ○ ✔）は、日本語のフォント（RoundedMgen+ など）では全角の字形で、
 * 1 桁のマスからはみ出して隣の文字に重なるので、半角の字形しか無い Nerd Font のものを使う
 */
const STATUS: Record<string, string> = { blocked: "\uf0f3", error: "\uf057", done: "\uf058", working: "\uf252", idle: "\uf10c" };

export function statusGlyph(status: string) {
  return STATUS[status] ?? "\uf059";
}

const COMMANDS: [RegExp, string][] = [
  [/^(nvim)$/, "\ue6ae"],
  [/^(vim?|view)$/, "\ue62b"],
  [/^(node|npm|npx|pnpm|yarn)$/, "\ue718"],
  [/^(bun|bunx)$/, "\ue76f"],
  [/^(python[\d.]*|uv|ipython)$/, "\ue73c"],
  [/^(java|gradlew?|mvn)$/, "\ue738"],
  [/^(go)$/, "\ue627"],
  [/^(cargo|rustc)$/, "\ue7a8"],
  [/^(ruby|irb|rails)$/, "\ue739"],
  [/^(git|lazygit|tig|gh)$/, "\ue702"],
  [/^(hunk|delta|diff)$/, "\uf440"],
  [/^(docker.*|lazydocker)$/, "\ue7b0"],
  [/^(psql|pgcli)$/, "\ue76e"],
];

/** ペインで動いているコマンドのアイコン。シェルと知らないコマンドは端末 */
export function commandIcon(command: string) {
  return COMMANDS.find(([pattern]) => pattern.test(command))?.[1] ?? ICON.terminal;
}
