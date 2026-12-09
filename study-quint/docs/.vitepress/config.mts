import { defineConfig } from 'vitepress'
import markdownItCjkFriendly from 'markdown-it-cjk-friendly'
import {
  buildQuintDownloadUrl,
  displayCommand,
  parseFenceInfo,
  quintFileName,
  splitCommands,
} from './preludes'
import { quintLanguage } from './quint.tmLanguage'

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

const EXPECT_LABEL: Record<string, string> = {
  ok: '<span class="quint-expect quint-expect-ok">✔ 問題なし</span>',
  fail: '<span class="quint-expect quint-expect-fail">✖ 反例・失敗が出る</span>',
  any: '<span class="quint-expect quint-expect-any">？ 実行ごとに変わる</span>',
}

export default defineConfig({
  ignoreDeadLinks: process.env.IGNORE_DEAD_LINKS === '1',
  lang: 'ja-JP',
  title: 'プログラマのための Quint 入門',
  description:
    '関数型プログラミングから状態機械・不変条件・モデル検査・並行性・分散プロトコルの検証までを、Quint で手を動かしながら学ぶハンズオン教材',
  base: process.env.VITEPRESS_BASE || '/',

  themeConfig: {
    nav: [
      { text: 'ホーム', link: '/' },
      { text: 'はじめに', link: '/setup' },
      { text: '第1章から始める', link: '/chapters/01-basics' },
      { text: 'Quint ↗', link: 'https://quint.sh/' },
    ],

    sidebar: [
      {
        text: 'はじめに',
        items: [{ text: '教材の進め方・quint コマンドの使い方', link: '/setup' }],
      },
      {
        text: '第1部：Quint で関数型プログラミング',
        items: [
          { text: '第1章 Quint の基本と型システム', link: '/chapters/01-basics' },
          { text: '第2章 データ型とコレクションで銀行をモデル化する', link: '/chapters/02-datatypes' },
        ],
      },
      {
        text: '第2部：状態機械と性質の検査',
        items: [
          { text: '第3章 振る舞いを形式化するとは何か', link: '/chapters/03-formalization' },
          { text: '第4章 Quint の状態機械', link: '/chapters/04-state-machines' },
          { text: '第5章 不変条件とランダムシミュレーション', link: '/chapters/05-simulation' },
          { text: '第6章 モデル検査で網羅的に確かめる', link: '/chapters/06-model-checking' },
        ],
      },
      {
        text: '第3部：並行・分散システムの検証',
        items: [
          { text: '第7章 並行性とインターリーブ', link: '/chapters/07-concurrency' },
          { text: '第8章 時相性質と公平性', link: '/chapters/08-temporal' },
          { text: '第9章 テストとトレースで実装とつなぐ', link: '/chapters/09-testing' },
          { text: '第10章 二相コミットによる銀行間送金', link: '/chapters/10-two-phase-commit' },
        ],
      },
    ],

    outline: { label: '目次', level: [2, 3] },
    docFooter: { prev: '前の章', next: '次の章' },
    search: { provider: 'local' },
    footer: { message: 'プログラマのための Quint 入門 — ハンズオン Web 教材' },
  },

  markdown: {
    languages: [quintLanguage as any],
    config(md) {
      md.use(markdownItCjkFriendly)
      const defaultFence = md.renderer.rules.fence!
      md.renderer.rules.fence = (tokens, idx, options, env, self) => {
        const token = tokens[idx]
        const parsed = parseFenceInfo(token.info)
        if (!parsed) return defaultFence(tokens, idx, options, env, self)

        const originalInfo = token.info
        token.info = 'quint'
        const rendered = defaultFence(tokens, idx, options, env, self)
        token.info = originalInfo

        const { kind, prelude, attrs } = parsed
        const preludeBadge = prelude
          ? `<span class="quint-prelude-badge">前提定義（${prelude}）自動付与</span>`
          : ''

        if (kind === 'repl') {
          // REPL の例：module="..." があれば同じページの前のコードブロックのモジュールを、
          // 前提定義があればそのモジュールを読み込んで REPL を開く
          const mod = attrs.module ?? prelude
          const command = mod ? `quint -r ${mod}.qnt::${mod}` : 'quint'
          const download =
            prelude && !attrs.module
              ? `<a class="quint-download-btn" href="${buildQuintDownloadUrl(`// ${prelude}`, prelude)}" download="${prelude}.qnt">⬇ ${prelude}.qnt</a>`
              : ''
          return `<div class="quint-code-wrapper quint-repl">
  <div class="quint-code-toolbar">
    <div class="quint-code-toolbar-left"><span class="quint-code-lang">Quint REPL</span>${preludeBadge}</div>
    <div class="quint-code-toolbar-right">${download}</div>
  </div>
  ${rendered}
  <div class="quint-command-bar"><span class="quint-command-label">$</span><code>${escapeHtml(command)}</code><span class="quint-command-note">を実行し、<code>&gt;&gt;&gt;</code> の後ろを 1 行ずつ入力します</span></div>
</div>`
        }

        // with="bank_v1" のように書くと、同じページの前のコードブロックのモジュールもファイルに含める
        const modules: Record<string, string> = (env.__quintModules ??= {})
        const withCode = (attrs.with ?? '')
          .split(',')
          .map((m) => m.trim())
          .filter(Boolean)
          .map((m) => modules[m] ?? `// (module ${m} が見つかりません)`)
        const fullCode = [...withCode, token.content].join('\n\n')
        const fileName = quintFileName(token.content)
        modules[fileName.replace(/\.qnt$/, '')] = token.content
        const downloadUrl = buildQuintDownloadUrl(fullCode, prelude)
        const withBadge = attrs.with
          ? `<span class="quint-prelude-badge">${escapeHtml(attrs.with)} も同じファイルに含む</span>`
          : ''
        const commands = splitCommands(attrs.cmd)
        const expects = splitCommands(attrs.expect)
        const commandRows = commands
          .map((c, i) => {
            const label = EXPECT_LABEL[expects[i] ?? 'ok'] ?? ''
            return `<div class="quint-command-bar"><span class="quint-command-label">$</span><code>${escapeHtml(displayCommand(c, fileName))}</code>${label}</div>`
          })
          .join('\n')
        const typecheckNote =
          attrs.typecheck === 'fail'
            ? '<span class="quint-expect quint-expect-fail">✖ わざとエラーになるコード</span>'
            : ''

        return `<div class="quint-code-wrapper">
  <div class="quint-code-toolbar">
    <div class="quint-code-toolbar-left"><span class="quint-code-lang">Quint</span>${preludeBadge}${withBadge}${typecheckNote}</div>
    <div class="quint-code-toolbar-right">
      <a class="quint-download-btn" href="${downloadUrl}" download="${fileName}" title="前提定義を含めた単体で動く .qnt ファイルを保存します">⬇ ${fileName}</a>
    </div>
  </div>
  ${rendered}
  ${commandRows}
</div>`
      }
    },
  },
})
