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
  // 第10章で作る二相コミットの仕様（第10章の 10.3 節のコードブロックと同じ内容であることを check-quint が確かめます）
  interbank_2pc: `module interbank_2pc {
  /// 銀行（alice の口座は east 銀行に、bob の口座は west 銀行にある）
  type Bank = str
  pure val BANKS: Set[Bank] = Set("east", "west")

  /// 各銀行（参加者）の状態
  type BankState =
    | Working    // まだ投票していない
    | Prepared   // 「実行できます」と投票した
    | Committed  // 実行した
    | Aborted    // 取り消した

  /// 調整役（決済センター）の状態
  type CoordState =
    | Undecided
    | DecidedCommit
    | DecidedAbort

  /// 銀行と調整役の間のメッセージ
  type Msg =
    | PreparedMsg(Bank)  // 銀行 → 調整役：「実行できます」
    | CommitMsg          // 調整役 → 銀行：「実行してください」
    | AbortMsg           // 調整役 → 銀行：「取り消してください」

  /// alice から bob への送金額と、最初の残高
  pure val AMOUNT = 30
  pure val ALICE0 = 100
  pure val BOB0 = 0

  var alice: int                 // east 銀行の alice の残高
  var held: int                  // east 銀行が、この送金のために押さえている額
  var bob: int                   // west 銀行の bob の残高
  var bank: Bank -> BankState
  var coord: CoordState
  var votes: Set[Bank]           // 調整役が受け取った「実行できます」
  var msgs: Set[Msg]             // 送られたメッセージ（失われず、何度でも読める）

  action init = all {
    alice' = ALICE0,
    held' = 0,
    bob' = BOB0,
    bank' = BANKS.mapBy(_ => Working),
    coord' = Undecided,
    votes' = Set(),
    msgs' = Set(),
  }

  // ---- 第 1 相：投票 ----

  /// east 銀行：送金額を押さえてから「実行できます」と投票する
  action eastPrepare = all {
    bank.get("east") == Working,
    alice >= AMOUNT,
    alice' = alice - AMOUNT,
    held' = AMOUNT,
    bank' = bank.set("east", Prepared),
    msgs' = msgs.union(Set(PreparedMsg("east"))),
    bob' = bob, coord' = coord, votes' = votes,
  }

  /// west 銀行：受け取れることを確かめて「実行できます」と投票する
  action westPrepare = all {
    bank.get("west") == Working,
    bank' = bank.set("west", Prepared),
    msgs' = msgs.union(Set(PreparedMsg("west"))),
    alice' = alice, held' = held, bob' = bob, coord' = coord, votes' = votes,
  }

  /// 投票前の銀行は、自分の判断で取り消してよい（口座の凍結など）
  action refuse(b: Bank): bool = all {
    bank.get(b) == Working,
    bank' = bank.set(b, Aborted),
    alice' = alice, held' = held, bob' = bob, coord' = coord, votes' = votes, msgs' = msgs,
  }

  /// 調整役：投票を受け取る
  action receiveVote(b: Bank): bool = all {
    coord == Undecided,
    msgs.contains(PreparedMsg(b)),
    votes' = votes.union(Set(b)),
    alice' = alice, held' = held, bob' = bob, bank' = bank, coord' = coord, msgs' = msgs,
  }

  // ---- 第 2 相：決定 ----

  /// 調整役：全員が「実行できます」と言ったら、実行を決める
  action decideCommit = all {
    coord == Undecided,
    votes == BANKS,
    coord' = DecidedCommit,
    msgs' = msgs.union(Set(CommitMsg)),
    alice' = alice, held' = held, bob' = bob, bank' = bank, votes' = votes,
  }

  /// 調整役：まだ決めていなければ、いつでも取り消しを決めてよい（タイムアウトなど）
  action decideAbort = all {
    coord == Undecided,
    coord' = DecidedAbort,
    msgs' = msgs.union(Set(AbortMsg)),
    alice' = alice, held' = held, bob' = bob, bank' = bank, votes' = votes,
  }

  /// 銀行：「実行してください」を受け取る
  action receiveCommit(b: Bank): bool = all {
    msgs.contains(CommitMsg),
    bank.get(b) == Prepared,
    bank' = bank.set(b, Committed),
    // east は押さえていたお金を送り出し、west は bob に入金する
    held' = if (b == "east") 0 else held,
    bob' = if (b == "west") bob + AMOUNT else bob,
    alice' = alice, coord' = coord, votes' = votes, msgs' = msgs,
  }

  /// 銀行：「取り消してください」を受け取る
  action receiveAbort(b: Bank): bool = all {
    msgs.contains(AbortMsg),
    bank.get(b) == Working or bank.get(b) == Prepared,
    bank' = bank.set(b, Aborted),
    // east は押さえていたお金を alice に戻す
    alice' = if (b == "east") alice + held else alice,
    held' = if (b == "east") 0 else held,
    bob' = bob, coord' = coord, votes' = votes, msgs' = msgs,
  }

  action step = any {
    eastPrepare,
    westPrepare,
    decideCommit,
    decideAbort,
    nondet b = BANKS.oneOf()
    any { refuse(b), receiveVote(b), receiveCommit(b), receiveAbort(b) },
  }

  // ---- 性質 ----

  /// すべての銀行が決着した
  val allDecided = BANKS.forall(b => bank.get(b) == Committed or bank.get(b) == Aborted)

  /// 合意：実行した銀行と、取り消した銀行が同時にいることはない
  val agreement = not(and {
    BANKS.exists(b => bank.get(b) == Committed),
    BANKS.exists(b => bank.get(b) == Aborted),
  })

  /// 保存則：決着したら、お金は増えも減りもしていない
  val conservation = allDecided implies (alice + bob == ALICE0 + BOB0 and held == 0)

  val safety = agreement and conservation

  /// 活性：いつか必ず、すべての銀行が決着する
  temporal eventuallyDecided = eventually(allDecided)

  /// すべての状態変数（公平性の指定に使う）
  val vars = (alice, held, bob, bank, coord, votes, msgs)
  /// 公平性を仮定した活性
  temporal fairDecided = weakFair(step, vars) implies eventuallyDecided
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
