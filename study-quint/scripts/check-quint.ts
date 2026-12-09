// 教材の全コードを、実際の quint で検証するスクリプト。
//
//   npm run quint:check                 … 全章を検証する
//   npm run quint:check -- 05           … ファイル名に 05 を含む章だけ検証する
//
// 検証する内容：
//   1. ```quint play ...``` のコードブロック：前提定義を付けたファイルを作り、
//      quint typecheck が通ること（typecheck="fail" なら失敗すること）と、
//      cmd に書いたコマンドが expect に書いた結果（ok / fail / any）になること。
//   2. ```quint repl ...``` のコードブロック：>>> の行を REPL に流し、出力が本文と一致すること。
//   3. <script setup> の ExerciseBox の演習：雛形（starterCode）が型検査を通り、cmd が starterExpect
//      （既定は fail）になること。解答（solutionCode）が型検査を通り、cmd が expect（既定は ok）になること。
//   4. prelude-source="bank_model" のコードブロックが、preludes.ts の前提定義と一字一句同じであること。
//
// 環境変数 QUINT_BACKEND=typescript で、quint run / test の評価器を TypeScript 版にできます
// （Rust 版の評価器を取得できない環境向け）。

import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import {
  PRELUDES,
  buildQuintSource,
  parseFenceInfo,
  quintFileName,
  splitCommands,
} from '../docs/.vitepress/preludes.ts'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const docsDir = join(root, 'docs')
const chaptersDir = join(docsDir, 'chapters')
const workDir = join(root, '.check')
const quintBin = join(root, 'node_modules', '.bin', 'quint')
const backend = process.env.QUINT_BACKEND

type Case = {
  where: string
  code: string
  prelude?: string
  cmd?: string
  expect?: string
  typecheck?: 'ok' | 'fail'
}

let failures = 0
let checked = 0

function fail(where: string, msg: string, output = '') {
  failures++
  console.log(`  ✖ ${where}: ${msg}`)
  if (output) console.log(output.split('\n').slice(-25).map((l) => `      ${l}`).join('\n'))
}

function runQuint(args: string[], cwd: string, input?: string) {
  const r = spawnSync(quintBin, args, { cwd, input, encoding: 'utf8', timeout: 15 * 60 * 1000 })
  return { status: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` }
}

function withBackend(sub: string, rest: string[]): string[] {
  if (backend && (sub === 'run' || sub === 'test') && !rest.some((a) => a.startsWith('--backend'))) {
    return [...rest, `--backend=${backend}`]
  }
  return rest
}

function checkCase(c: Case) {
  checked++
  const fileName = quintFileName(c.code)
  const dir = join(workDir, String(checked).padStart(3, '0'))
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, fileName), buildQuintSource(c.code, c.prelude))

  const tc = runQuint(['typecheck', fileName], dir)
  const wantTc = c.typecheck ?? 'ok'
  if ((tc.status === 0) !== (wantTc === 'ok')) {
    fail(c.where, `typecheck: 期待 ${wantTc}、実際 ${tc.status === 0 ? 'ok' : 'fail'}`, tc.out)
    return
  }
  if (wantTc === 'fail') return

  const cmds = splitCommands(c.cmd)
  const expects = splitCommands(c.expect)
  cmds.forEach((cmd, i) => {
    const want = expects[i] ?? 'ok'
    const [sub, ...rest] = cmd.split(/\s+/)
    const args = [sub, fileName, ...withBackend(sub, rest)]
    // verify --temporal で Apalache が聞いてくる確認には答えない（TLC を使う想定）
    const r = runQuint(args, dir, '')
    const got = r.status === 0 ? 'ok' : 'fail'
    // quint が想定外の理由（構文エラー・ダウンロード失敗など）で止まったときは、fail と区別する
    const broken = /error: (parsing failed|typechecking failed|Argument error|Runtime error)|QNT516|ENOTFOUND|Forbidden/.test(r.out)
    if (broken) {
      fail(c.where, `quint ${args.join(' ')} が想定外のエラーで止まった`, r.out)
    } else if (want !== 'any' && got !== want) {
      fail(c.where, `quint ${args.join(' ')}: 期待 ${want}、実際 ${got}`, r.out)
    }
  })
}

// REPL の例：>>> の行を入力、それに続く行を期待する出力として比べる
function checkRepl(
  where: string,
  content: string,
  prelude?: string,
  module?: { name: string; code: string; prelude?: string },
) {
  checked++
  const inputs: string[] = []
  const expected: string[][] = []
  for (const line of content.replace(/\s+$/, '').split('\n')) {
    if (line.startsWith('>>> ')) {
      inputs.push(line.slice(4))
      expected.push([])
    } else if (expected.length > 0) {
      expected[expected.length - 1].push(line)
    }
  }
  const dir = join(workDir, String(checked).padStart(3, '0'))
  mkdirSync(dir, { recursive: true })
  const args: string[] = []
  if (module) {
    writeFileSync(join(dir, `${module.name}.qnt`), buildQuintSource(module.code, module.prelude))
    args.push('-r', `${module.name}.qnt::${module.name}`)
  } else if (prelude) {
    writeFileSync(join(dir, `${prelude}.qnt`), PRELUDES[prelude] + '\n')
    args.push('-r', `${prelude}.qnt::${prelude}`)
  }
  if (backend) args.push(`--backend=${backend}`)
  const r = runQuint(args, dir, inputs.join('\n') + '\n')
  const chunks = r.out.split('>>> ').slice(1).map((s) => s.replace(/\s+$/, ''))
  inputs.forEach((input, i) => {
    const want = expected[i].join('\n').replace(/\s+$/, '')
    const got = (chunks[i] ?? '').replace(/\s+$/, '')
    if (want !== got) {
      fail(where, `REPL「${input}」の出力が違う\n      期待: ${want}\n      実際: ${got}`)
    }
  })
}

function extractExercises(md: string): Record<string, any> {
  const m = md.match(/<script setup>([\s\S]*?)<\/script>/)
  if (!m) return {}
  const names = [...m[1].matchAll(/^const\s+(\w+)\s*=/gm)].map((x) => x[1])
  const ctx: Record<string, any> = {}
  vm.runInNewContext(`${m[1]}\n;__out = { ${names.join(', ')} }`, ctx)
  return Object.fromEntries(Object.entries(ctx.__out).filter(([, v]: any) => v && v.solutionCode))
}

function checkChapter(file: string) {
  const md = readFileSync(join(docsDir, file), 'utf8')
  console.log(`● ${file}`)
  const lines = md.split('\n')
  let section = ''
  const modules: Record<string, { code: string; prelude?: string }> = {}
  for (let i = 0; i < lines.length; i++) {
    const h = lines[i].match(/^#{2,3}\s+(\d+\.\d+)/)
    if (h) section = h[1]
    const fence = lines[i].match(/^```(quint\s+.*)$/)
    if (!fence) continue
    const info = parseFenceInfo(fence[1])
    let j = i + 1
    while (j < lines.length && lines[j] !== '```') j++
    const content = lines.slice(i + 1, j).join('\n')
    const where = `${file}:${i + 1}${section ? ` (${section})` : ''}`
    i = j
    if (!info) continue
    if (info.kind === 'repl') {
      const modName = info.attrs.module
      if (modName && !modules[modName]) {
        fail(where, `module="${modName}" のコードブロックが、このページのこれより前にない`)
        continue
      }
      checkRepl(where, content, info.prelude, modName ? { name: modName, ...modules[modName] } : undefined)
      continue
    }
    const name = quintFileName(content).replace(/\.qnt$/, '')
    modules[name] = { code: content, prelude: info.prelude }
    const withCode = (info.attrs.with ?? '')
      .split(',')
      .map((m) => m.trim())
      .filter(Boolean)
      .map((m) => {
        if (!modules[m]) fail(where, `with="${m}" のコードブロックが、このページのこれより前にない`)
        return modules[m]?.code ?? ''
      })
    const src = info.attrs['prelude-source']
    if (src && content.trim() !== PRELUDES[src]?.trim()) {
      fail(where, `prelude-source="${src}" のコードが preludes.ts の前提定義と一致しない`)
    }
    // same-as="mbt/bank_mbt.qnt" のように書くと、リポジトリのファイルが、このブロックから作る .qnt と同じかを確かめる
    const sameAs = info.attrs['same-as']
    if (sameAs) {
      const expected = buildQuintSource([...withCode, content].join('\n\n'), info.prelude)
      let actual = ''
      try {
        actual = readFileSync(join(root, sameAs), 'utf8')
      } catch {
        fail(where, `same-as="${sameAs}" のファイルがない`)
      }
      if (actual && actual !== expected) {
        fail(where, `same-as="${sameAs}" のファイルの中身が、このコードブロックと一致しない`)
      }
    }
    checkCase({
      where,
      code: [...withCode, content].join('\n\n'),
      prelude: info.prelude,
      cmd: info.attrs.cmd,
      expect: info.attrs.expect,
      typecheck: info.attrs.typecheck as any,
    })
  }

  for (const [name, ex] of Object.entries(extractExercises(md))) {
    checkCase({
      where: `${file} ${name}（雛形）`,
      code: ex.starterCode,
      prelude: ex.prelude,
      cmd: ex.cmd,
      expect: ex.starterExpect ?? 'fail',
    })
    checkCase({
      where: `${file} ${name}（解答）`,
      code: ex.solutionCode,
      prelude: ex.prelude,
      cmd: ex.cmd,
      expect: ex.expect ?? 'ok',
    })
  }
}

rmSync(workDir, { recursive: true, force: true })
mkdirSync(workDir, { recursive: true })
console.log(execFileSync(quintBin, ['--version'], { encoding: 'utf8' }).trim().replace(/^/, 'quint '))

for (const [key, src] of Object.entries(PRELUDES)) {
  checkCase({ where: `前提定義 ${key}`, code: src })
}

const filter = process.argv[2]
const pages = [
  'setup.md',
  ...readdirSync(chaptersDir)
    .filter((f) => f.endsWith('.md'))
    .sort()
    .map((f) => `chapters/${f}`),
]
for (const file of pages) {
  if (filter && !file.includes(filter)) continue
  checkChapter(file)
}

console.log(`\n${checked} 件を検証、失敗 ${failures} 件`)
process.exit(failures === 0 ? 0 : 1)
