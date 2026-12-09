// 前提定義（プレリュード）と、コードブロックから .qnt ファイルを作る関数。
// 本文では見やすさのために本題のモジュールだけを表示し、
// ダウンロードするファイルには前提定義のモジュールを先頭に付けて、単体で動くようにします。
// scripts/check-quint.ts も同じ関数で .qnt ファイルを作って検証します。

export const PRELUDES: Record<string, string> = {
  // 第2章で作る銀行のドメインモデル（第2章の 2.6 節のコードブロックと同じ内容であることを check-quint が確かめます）
  bank_model: `module bank_model {
  /// 口座 ID
  type Account = str
  /// 口座ごとの残高
  type Balances = Account -> int

  /// 取引
  type Tx =
    | Deposit({ account: Account, amount: int })
    | Withdraw({ account: Account, amount: int })
    | Transfer({ src: Account, dst: Account, amount: int })

  /// この教材で使う口座
  pure val ACCOUNTS: Set[Account] = Set("alice", "bob", "carol")

  /// すべての口座を残高 0 で開く
  pure def openAll(accounts: Set[Account]): Balances = accounts.mapBy(_ => 0)

  /// 全口座の残高の合計
  pure def total(b: Balances): int = b.keys().fold(0, (sum, a) => sum + b.get(a))

  /// 入金・出金（残高の確認はしない）
  pure def credit(b: Balances, a: Account, n: int): Balances = b.setBy(a, x => x + n)
  pure def debit(b: Balances, a: Account, n: int): Balances = b.setBy(a, x => x - n)

  /// 取引を実行してよいか（業務ルール）
  pure def canApply(b: Balances, tx: Tx): bool = match tx {
    | Deposit(d) => d.amount > 0
    | Withdraw(w) => w.amount > 0 and b.get(w.account) >= w.amount
    | Transfer(t) => t.amount > 0 and t.src != t.dst and b.get(t.src) >= t.amount
  }

  /// 取引を適用した後の残高
  pure def applyTx(b: Balances, tx: Tx): Balances = match tx {
    | Deposit(d) => b.credit(d.account, d.amount)
    | Withdraw(w) => b.debit(w.account, w.amount)
    | Transfer(t) => b.debit(t.src, t.amount).credit(t.dst, t.amount)
  }

  /// 取引によって銀行全体の預金総額がいくら変わるか
  pure def delta(tx: Tx): int = match tx {
    | Deposit(d) => d.amount
    | Withdraw(w) => -w.amount
    | Transfer(_) => 0
  }
}`,
}

/** コードブロックに前提定義を付けた、単体で動く .qnt ファイルの中身を返す */
export function buildQuintSource(code: string, preludeKey?: string): string {
  const body = code.replace(/\s+$/, '') + '\n'
  if (!preludeKey) return body
  const prelude = PRELUDES[preludeKey]
  if (!prelude) throw new Error(`unknown prelude: ${preludeKey}`)
  return `// === 前提定義（${preludeKey}） ===\n${prelude}\n\n// === ここから本題 ===\n${body}`
}

/**
 * ファイル名に使うメインモジュールの名前を返す。
 * Quint はファイル名からメインモジュールを決めるので、最後のモジュール名をファイル名にすれば
 * `quint run <モジュール名>.qnt` がそのまま動きます。
 */
export function mainModuleName(code: string): string | undefined {
  const names = [...code.matchAll(/^\s*module\s+([A-Za-z_][A-Za-z0-9_]*)/gm)].map((m) => m[1])
  return names[names.length - 1]
}

export function quintFileName(code: string, fallback = 'example'): string {
  return `${mainModuleName(code) ?? fallback}.qnt`
}

/** .qnt ファイルとしてダウンロードするための data URI */
export function buildQuintDownloadUrl(code: string, preludeKey?: string): string {
  return `data:text/plain;charset=utf-8,${encodeURIComponent(buildQuintSource(code, preludeKey))}`
}

/**
 * 表示する実行コマンド。cmd は "run --invariant=noNegative" のように、サブコマンドとオプションを書く。
 * ファイル名はサブコマンドの直後に入れる。"repl" は `quint -r ファイル::モジュール` にする。
 */
export function displayCommand(cmd: string, fileName: string): string {
  const [sub, ...rest] = cmd.trim().split(/\s+/)
  if (sub === 'repl') {
    return `quint -r ${fileName}::${fileName.replace(/\.qnt$/, '')}`
  }
  return ['quint', sub, fileName, ...rest].join(' ')
}

/** "run --a; verify --b" のように ; で区切った複数のコマンドを分ける */
export function splitCommands(cmd?: string): string[] {
  return (cmd ?? '')
    .split(';')
    .map((c) => c.trim())
    .filter(Boolean)
}

/** ```quint play:bank_model cmd="run --invariant=noNegative" expect="fail" のような info 文字列を読む */
export function parseFenceInfo(info: string) {
  const m = info.trim().match(/^quint\s+(play|repl)(?::([A-Za-z_][A-Za-z0-9_]*))?(.*)$/)
  if (!m) return null
  const attrs: Record<string, string> = {}
  for (const a of m[3].matchAll(/([A-Za-z-]+)="([^"]*)"/g)) attrs[a[1]] = a[2]
  return { kind: m[1] as 'play' | 'repl', prelude: m[2], attrs }
}
