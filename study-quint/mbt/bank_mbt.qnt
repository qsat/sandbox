// === 前提定義（bank_model） ===
module bank_model {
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
}

// === ここから本題 ===
module bank_mbt {
  import bank_model.*

  /// 依頼の種類（"deposit" / "withdraw" / "transfer"）
  type Kind = str

  var balances: Balances
  /// 直前の依頼の結果（"none" / "ok" / "rejected"）
  var lastResult: str

  action init = all {
    balances' = openAll(ACCOUNTS),
    lastResult' = "none",
  }

  /// 依頼を取引に直す
  pure def toTx(kind: Kind, a: Account, b: Account, n: int): Tx =
    if (kind == "deposit") Deposit({ account: a, amount: n })
    else if (kind == "withdraw") Withdraw({ account: a, amount: n })
    else Transfer({ src: a, dst: b, amount: n })

  /// 窓口に依頼が 1 件届く。業務ルールに合えば実行し、合わなければ断る
  action request(kind: Kind, a: Account, b: Account, n: int): bool = {
    val tx = toTx(kind, a, b, n)
    if (canApply(balances, tx))
      all { balances' = applyTx(balances, tx), lastResult' = "ok" }
    else
      all { balances' = balances, lastResult' = "rejected" }
  }

  action step = {
    nondet kind = Set("deposit", "withdraw", "transfer").oneOf()
    nondet a = ACCOUNTS.oneOf()
    nondet b = ACCOUNTS.oneOf()
    nondet n = 1.to(100).oneOf()
    request(kind, a, b, n)
  }

  invariant noNegative = ACCOUNTS.forall(a => balances.get(a) >= 0)
}
