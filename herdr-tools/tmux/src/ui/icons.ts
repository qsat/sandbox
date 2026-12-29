/**
 * 一覧に出す Nerd Font のアイコン（Devicons など）。どれも半角 1 桁。
 * 字形は 1 桁より広く、後ろが空白ならそこへはみ出して描かれるので、文字との間は 2 桁あける。字形で書くと読めないので、コードポイントで書く
 */
export const ICON = {
  branch: "\ue0a0",
  resume: "\uf01e",
  search: "\uf002",
  git: "\ue702",
  terminal: "\uf489",
  ellipsis: "\uf141",
  child: "\uf149",
  finished: "\uf00d",
};

/**
 * 状態の印。utils の statusIcon（▲ ● ○ ✔）は、日本語のフォント（RoundedMgen+ など）では全角の字形で、
 * 1 桁のマスからはみ出して隣の文字に重なるので、半角の字形しか無い Nerd Font のものを使う
 */
const STATUS: Record<string, string> = { blocked: "\uf0f3", error: "\uf057", done: "\uf058", working: "\uf111", idle: "\uf10c" };

export function statusGlyph(status: string) {
  return STATUS[status] ?? "\uf059";
}

/** 言語・種類ごとのアイコンと色（256 色） */
const LANGUAGE = {
  typescript: { icon: "\ue628", color: 74 },
  javascript: { icon: "\ue781", color: 185 },
  java: { icon: "\ue738", color: 173 },
  scala: { icon: "\ue737", color: 167 },
  go: { icon: "\ue627", color: 80 },
  rust: { icon: "\ue7a8", color: 180 },
  python: { icon: "\ue73c", color: 179 },
  ruby: { icon: "\ue739", color: 167 },
  lua: { icon: "\ue620", color: 74 },
  docker: { icon: "\ue7b0", color: 74 },
  config: { icon: "\ue615", color: 246 },
};
type Language = keyof typeof LANGUAGE;

/** リポジトリの直下にあるファイルから、主な言語を決める。上ほど優先（道具として package.json や Dockerfile を置くリポジトリが多いので、それらは後ろ） */
const MARKERS: [RegExp, Language][] = [
  [/^Cargo\.toml$/, "rust"],
  [/^go\.mod$/, "go"],
  [/^build\.sbt$/, "scala"],
  [/^(pom\.xml|build\.gradle(\.kts)?)$/, "java"],
  [/^(pyproject\.toml|requirements\.txt|setup\.py)$/, "python"],
  [/^Gemfile$/, "ruby"],
  [/^(tsconfig.*\.json|deno\.jsonc?)$/, "typescript"],
  [/^package\.json$/, "javascript"],
  [/^(\.luarc\.json|init\.lua)$/, "lua"],
  [/^(Dockerfile|(docker-)?compose\.ya?ml)$/, "docker"],
  [/^(dot_.+|\.chezmoi.*|Brewfile)$/, "config"],
];

export interface Icon {
  icon: string;
  color: number;
}

export function repositoryIcon(files: string[]): Icon {
  const language = MARKERS.find(([pattern]) => files.some((f) => pattern.test(f)))?.[1];
  return language ? LANGUAGE[language] : { icon: ICON.git, color: 173 };
}

const COMMANDS: [RegExp, string][] = [
  [/^(nvim)$/, "\ue6ae"],
  [/^(vim?|view)$/, "\ue62b"],
  [/^(node|npm|npx|pnpm|yarn)$/, "\ue718"],
  [/^(bun|bunx)$/, "\ue76f"],
  [/^(python[\\d.]*|uv|ipython)$/, "\ue73c"],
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
