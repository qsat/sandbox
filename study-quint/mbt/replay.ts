// モデルベーステスト：Quint の仕様から作ったトレースを、TypeScript の実装に再生して突き合わせる。
//
//   node mbt/replay.ts                      … mbt/bank.ts（バグ入り）を検査する
//   node mbt/replay.ts mbt/bank_fixed.ts    … 直した実装を検査する
//
// 1. quint run で、仕様 bank_mbt.qnt のトレースを ITF（JSON）として書き出す。
// 2. 各トレースについて、実装の Bank を作り、各ステップで仕様が選んだ依頼（nondetPicks）を実装に渡す。
// 3. 実装の結果（成功したか、断ったか）と残高が、仕様の次の状態と一致するかを確かめる。

import { spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const implPath = resolve(process.argv[2] ?? join(here, 'bank.ts'))
const { Bank } = await import(pathToFileURL(implPath).href)

const N_TRACES = 200
const outDir = mkdtempSync(join(tmpdir(), 'quint-mbt-'))
const quint = join(here, '..', 'node_modules', '.bin', 'quint')

// 1. 仕様からトレースを作る
const r = spawnSync(
  quint,
  [
    'run',
    join(here, 'bank_mbt.qnt'),
    '--mbt',
    '--max-steps=10',
    `--max-samples=${N_TRACES}`,
    `--n-traces=${N_TRACES}`,
    `--out-itf=${join(outDir, 'trace.itf.json')}`,
    ...(process.env.QUINT_BACKEND ? [`--backend=${process.env.QUINT_BACKEND}`] : []),
  ],
  { encoding: 'utf8' },
)
if (r.status !== 0) {
  console.error(r.stdout, r.stderr)
  process.exit(2)
}

// ITF の値を JavaScript の値に直す
function decode(v: any): any {
  if (v === null || typeof v !== 'object') return v
  if (Array.isArray(v)) return v.map(decode)
  if ('#bigint' in v) return Number(v['#bigint'])
  if ('#map' in v) return new Map(v['#map'].map(([k, x]: any) => [decode(k), decode(x)]))
  if ('#set' in v) return new Set(v['#set'].map(decode))
  if ('#tup' in v) return v['#tup'].map(decode)
  if ('tag' in v && 'value' in v) return { tag: v.tag, value: decode(v.value) }
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, decode(x)]))
}

const pick = (picks: any, name: string) => picks[name].value
const show = (m: Map<string, number>) => [...m.entries()].map(([k, v]) => `${k}: ${v}`).join(', ')
const sameBalances = (spec: Map<string, number>, impl: Map<string, number>) =>
  spec.size === impl.size && [...spec.entries()].every(([k, v]) => impl.get(k) === v)

// 2. と 3. トレースを実装に再生する
const files = readdirSync(outDir).filter((f) => f.endsWith('.itf.json')).sort()
let steps = 0
for (const file of files) {
  const trace = JSON.parse(readFileSync(join(outDir, file), 'utf8'))
  const states = trace.states.map(decode)
  const bank = new Bank([...states[0].balances.keys()])

  for (let i = 1; i < states.length; i++) {
    const s = states[i]
    const picks = s['mbt::nondetPicks']
    const kind: string = pick(picks, 'kind')
    const a: string = pick(picks, 'a')
    const b: string = pick(picks, 'b')
    const n: number = pick(picks, 'n')
    const request = kind === 'transfer' ? `transfer(${a} -> ${b}, ${n})` : `${kind}(${a}, ${n})`

    let result = 'ok'
    try {
      if (kind === 'deposit') bank.deposit(a, n)
      else if (kind === 'withdraw') bank.withdraw(a, n)
      else bank.transfer(a, b, n)
    } catch {
      result = 'rejected'
    }
    steps++

    if (result !== s.lastResult || !sameBalances(s.balances, bank.balances)) {
      console.log(`✖ 仕様と実装が食い違いました（${file} のステップ ${i}）`)
      console.log(`  依頼:       ${request}`)
      console.log(`  仕様の結果: ${s.lastResult}  残高 { ${show(s.balances)} }`)
      console.log(`  実装の結果: ${result}  残高 { ${show(bank.balances)} }`)
      process.exit(1)
    }
  }
}
console.log(`✔ ${files.length} 本のトレース（${steps} ステップ）で、仕様と実装が一致しました`)
