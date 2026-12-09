# 第6章：モデル検査で網羅的に確かめる

第5章の `quint run` は、ランダムに作った振る舞いを 1 万本調べる方法でした。手軽で速い一方、第3章で見たとおり「**運が悪ければ見逃す**」方法でもあります。この章では、`quint run` では見つけにくいバグを用意し、`quint verify` で**網羅的に**探します。そして、第3章の「どこまで調べたか」の表を、実際のコマンドで回収します。

::: warning この章から Java 17 以上が必要です
`quint verify` は、モデル検査器の Apalache（既定）や TLC を使います。どちらも Java で動くので、Java 17 以上を入れておいてください。初回の実行時に、モデル検査器が自動でダウンロードされます。
:::

## 6.1 ランダムでは見つけにくいバグ

銀行に「引き出し手数料：引き出し額の 1%（端数は切り上げ）」というルールを足します。窓口の残高確認 `canWithdraw` と、実際の引き落としを別の人が書いたとしましょう。

```quint play:bank_model cmd="run; verify --max-steps=3" expect="any; fail"
module bank_fee {
  import bank_model.*

  /// 引き出し手数料：1%（端数は切り上げ）
  pure def fee(amount: int): int = (amount + 99) / 100

  /// 窓口の残高確認（手数料込みで足りるか）
  pure def canWithdraw(b: Balances, a: Account, amount: int): bool =
    amount > 0 and b.get(a) >= amount + amount / 100

  var balances: Balances

  action init = balances' = openAll(ACCOUNTS)

  action deposit(a: Account, amount: int): bool = all {
    amount > 0,
    balances' = balances.credit(a, amount),
  }

  action withdraw(a: Account, amount: int): bool = all {
    canWithdraw(balances, a, amount),
    balances' = balances.debit(a, amount + fee(amount)),
  }

  action step = {
    nondet a = ACCOUNTS.oneOf()
    nondet amount = 1.to(1000000).oneOf()
    any { deposit(a, amount), withdraw(a, amount) }
  }

  invariant noNegative = ACCOUNTS.forall(a => balances.get(a) >= 0)
}
```

よく見ると、`canWithdraw` は手数料を `amount / 100`（**切り捨て**）で見積もり、実際の引き落としは `fee(amount)`（**切り上げ**）を使っています。端数がある金額で、残高が「引き出し額 + 切り捨ての手数料」ちょうどのとき、引き落とし後の残高が -1 になります。

`quint run` を何度か実行してみましょう。

```text
$ quint run bank_fee.qnt
[ok] No violation found (285ms at 35088 traces/second).
$ quint run bank_fee.qnt
[ok] No violation found (193ms at 51813 traces/second).
$ quint run bank_fee.qnt
[violation] Found an issue (226ms at 34385 traces/second).
```

（出力は一部を省略しています。）見つかったり見つからなかったりします。金額は 1 から 1,000,000 までなので、ランダムに選んだ金額が「残高とぴったり噛み合う」確率はとても低いのです。**`[ok]` が出たからといって、バグがないとは言えない**ことがよく分かります。

## 6.2 `quint verify`：有界モデル検査（Apalache）

`quint verify` を使うと、結果は毎回同じです。

```text
$ quint verify bank_fee.qnt --max-steps=3
An example execution:

[State 0] { balances: Map("alice" -> 0, "bob" -> 0, "carol" -> 0) }

[State 1] { balances: Map("alice" -> 1, "bob" -> 0, "carol" -> 0) }

[State 2] { balances: Map("alice" -> -1, "bob" -> 0, "carol" -> 0) }

[violation] Found an issue (5049ms).
  ❌ noNegative
error: found a counterexample
```

数秒で、**alice が 1 を預け、1 を引き出す**という最小の反例が出ました。1 の 1% の手数料は、切り捨てなら 0、切り上げなら 1 です。窓口は「残高 1 ≥ 1 + 0」で通し、引き落としは 1 + 1 = 2 を引くので、残高が -1 になります。

`quint verify` が既定で使う **Apalache** は、ランダムに振る舞いを作るのではなく、次のように調べます。

1. 「初期状態から `step` を最大 N 回（`--max-steps`、既定 10）たどった結果、不変条件が破れる」という条件を、**金額や口座を未知数のまま**論理式にする。
2. その論理式を満たす値があるかを、SMT ソルバー（制約を解く専用のプログラム）に解かせる。
3. 解があれば、それが反例。なければ、**N ステップ以内の振る舞いでは、どんな金額・口座を選んでも不変条件は破れない**。

ランダムシミュレーションが「くじを 1 万回引いて当たりを探す」方法だとすれば、Apalache は「**当たりの条件を方程式にして解く**」方法です。当たりの確率がどれだけ低くても、条件を満たす値があれば必ず見つかります。第2章で「Quint では再帰が書けず、すべてが有限」だったのは、仕様をこのような論理式に翻訳できるようにするためでした。

::: tip 有界であることに注意
`--max-steps=3` で「問題なし」と言われたら、分かるのは「3 ステップ以内の振る舞いには問題がない」ことだけです。4 ステップ目で初めて起きるバグは見つかりません。ステップ数を増やすほど確かさは増しますが、計算は急に重くなります。手数料を直した版（演習 6.1）で `quint verify` を既定の 10 ステップで実行すると、手元の環境では 25 秒ほどかかりました。
:::

## 6.3 `--backend=tlc`：有限の模型をすべて探索する（TLC）

もう 1 つのモデル検査器 **TLC** は、到達できる状態を**1 つずつ全部数え上げる**方法です。数え上げられるように、模型を小さくします。

```quint play:bank_model cmd="verify --backend=tlc" expect="fail"
module bank_fee_small {
  import bank_model.*

  /// 状態を有限にするための、残高の上限
  pure val MAX_BALANCE = 5

  pure def fee(amount: int): int = (amount + 99) / 100

  pure def canWithdraw(b: Balances, a: Account, amount: int): bool =
    amount > 0 and b.get(a) >= amount + amount / 100

  var balances: Balances

  action init = balances' = openAll(ACCOUNTS)

  action deposit(a: Account, amount: int): bool = all {
    amount > 0,
    balances.get(a) + amount <= MAX_BALANCE,
    balances' = balances.credit(a, amount),
  }

  action withdraw(a: Account, amount: int): bool = all {
    canWithdraw(balances, a, amount),
    balances' = balances.debit(a, amount + fee(amount)),
  }

  action step = {
    nondet a = ACCOUNTS.oneOf()
    nondet amount = 1.to(3).oneOf()
    any { deposit(a, amount), withdraw(a, amount) }
  }

  invariant noNegative = ACCOUNTS.forall(a => balances.get(a) >= 0)
}
```

金額を 1 から 3 に、残高を 5 以下に絞りました。TLC の出力は TLA+（Quint の元になった言語）の書き方ですが、読み方は同じです。

```text
$ quint verify bank_fee_small.qnt --backend=tlc
...
Error: Invariant q_inv is violated.
Error: The behavior up to this point is:
State 1: <Initial predicate>
balances = [alice |-> 0, bob |-> 0, carol |-> 0]

State 2: <deposit("alice",1) line 74, col 3 to line 76, col 55 of module bank_fee_small>
balances = [alice |-> 1, bob |-> 0, carol |-> 0]

State 3: <withdraw("alice",1) line 82, col 3 to line 83, col 74 of module bank_fee_small>
balances = [alice |-> -1, bob |-> 0, carol |-> 0]

93 states generated, 53 distinct states found, 38 states left on queue.

[violation] Found an issue (892ms).
error: found a counterexample
```

- TLC は**幅優先**で状態を広げるので、見つかる反例は**最短**です。
- 各状態に、そこへ来たアクションの名前と引数（`deposit("alice",1)`）が表示されるので、反例がとても読みやすくなります。

`canWithdraw` を直した版（`b.get(a) >= amount + fee(amount)`）で同じコマンドを実行すると、次のように表示されます。

```text
Model checking completed. No error has been found.
2269 states generated, 216 distinct states found, 0 states left on queue.
The depth of the complete state graph search is 8.

[ok] No violation found (871ms).
```

`216 distinct states found, 0 states left on queue` は「**到達できる状態は 216 個で、そのすべてを調べ終えた**」という意味です（3 口座 × 残高 0〜5 の 6 通り = 6³ = 216）。ステップ数の上限もありません。この小さな模型については、**バグがないと言い切れます**。

::: warning TLC は状態が有限でないと終わらない
`MAX_BALANCE` を外すと、預け入れを繰り返して残高がいくらでも大きくなるので、到達できる状態は無限にあります。TLC は数え上げ終わらず、止まりません。TLC を使うときは、定数で範囲を絞った小さな模型を作ります。第3章の「スモールスコープ仮説」（バグの多くは小さな例で再現する）が、ここで効いてきます。
:::

## 6.4 帰納的不変条件：長さに制限なく確かめる

Apalache は有界、TLC は有限の模型に限られます。では、**金額も残高も無制限で、何ステップ先でも**不変条件が成り立つと言うにはどうすればよいでしょうか。答えは、数学的帰納法と同じ考え方です。

ドミノ倒しにたとえると、「すべてのドミノが倒れる」と言うには、次の 2 つを示せば十分でした。

1. 最初のドミノが倒れる。
2. どのドミノも、倒れたら次のドミノを倒す。

不変条件 `Inv` についても、次の 2 つを示せば、到達できるすべての状態で `Inv` が成り立ちます。

1. **初期状態で `Inv` が成り立つ**（`init` の後に `Inv`）。
2. **`Inv` が成り立つどんな状態から `step` しても、次の状態で `Inv` が成り立つ**。

2 つ目は「到達できる状態から」ではなく「`Inv` を満たす**どんな**状態から」なのがポイントです。こうして 1 ステップ分だけを調べればよいので、振る舞いの長さに制限がなくなります。この 2 つを満たす `Inv` を**帰納的不変条件**と呼びます。

試してみましょう。第4章の銀行に、「残高の合計は 0 以上」という不変条件を付けます。これは正しい性質です（各口座が 0 以上なら合計も 0 以上）。

```quint play:bank_model cmd="verify --inductive-invariant=weakInv; verify --inductive-invariant=strongInv" expect="fail; ok"
module bank_ind {
  import bank_model.*

  var balances: Balances

  action init = balances' = openAll(ACCOUNTS)

  action execute(tx: Tx): bool = all {
    canApply(balances, tx),
    balances' = applyTx(balances, tx),
  }

  action step = {
    nondet a = ACCOUNTS.oneOf()
    nondet b = ACCOUNTS.oneOf()
    nondet n = 1.to(100).oneOf()
    any {
      execute(Deposit({ account: a, amount: n })),
      execute(Withdraw({ account: a, amount: n })),
      execute(Transfer({ src: a, dst: b, amount: n })),
    }
  }

  /// 示したい性質：残高の合計は 0 以上
  invariant totalNonNeg = total(balances) >= 0

  /// 帰納的不変条件の候補 1：示したい性質そのもの
  val weakInv = and {
    balances.in(ACCOUNTS.setOfMaps(Int)),
    total(balances) >= 0,
  }

  /// 帰納的不変条件の候補 2：もっと強い性質（各口座が 0 以上）
  val strongInv = and {
    balances.in(ACCOUNTS.setOfMaps(Int)),
    ACCOUNTS.forall(a => balances.get(a) >= 0),
  }
}
```

- `balances.in(ACCOUNTS.setOfMaps(Int))` は「`balances` は、`ACCOUNTS` から整数へのマップのどれか」という意味です。帰納的不変条件の検査では、初期状態からではなく「条件を満たすどんな状態からでも」調べるので、**状態変数がどんな値の範囲にあるか**を最初に書いておきます（Apalache の決まりです）。
- `Int` はすべての整数の集合です。

まず `weakInv` を調べます。

```text
$ quint verify bank_ind.qnt --inductive-invariant=weakInv
> [2/3] Checking whether 'step' preserves the inductive invariant 'weakInv'...
An example execution:

[State 0] { balances: Map("alice" -> -73, "bob" -> 74, "carol" -> -1) }

[State 1] { balances: Map("alice" -> -73, "bob" -> 0, "carol" -> -1) }

[violation] Found an issue (6480ms).
error: found a counterexample
```

[2/3] の「`step` が `weakInv` を保つか」で反例が出ました。しかし、この反例の最初の状態（alice が -73）は、**初期状態からは決して到達できない**状態です。合計は -73 + 74 - 1 = 0 なので `weakInv` は満たしていますが、そこから bob が 74 を引き出すと合計が -74 になります。

これは、`totalNonNeg` が**正しいけれど、帰納的ではない**ことを意味します。「合計が 0 以上」というだけでは、次のステップで合計が 0 以上であることを保証する情報が足りないのです。そこで、より強い `strongInv`（各口座が 0 以上）を調べます。

```text
$ quint verify bank_ind.qnt --inductive-invariant=strongInv
> [1/3] Checking whether the initial state satisfies the inductive invariant 'strongInv'...
> [2/3] Checking whether 'step' preserves the inductive invariant 'strongInv'...
> [3/3] Checking whether the inductive invariant 'strongInv' implies 'totalNonNeg'...
[ok] No violation found (6759ms).
```

3 つの段階がすべて通りました。

1. 初期状態で `strongInv` が成り立つ。
2. `strongInv` を満たすどんな状態から `step` しても、`strongInv` が成り立つ。
3. `strongInv` が成り立てば、宣言した不変条件 `totalNonNeg` も成り立つ。

よって、**金額や残高に上限を設けず、何ステップ先でも** `totalNonNeg` は成り立ちます。帰納的不変条件を見つけるには人の工夫が要りますが（この例では「合計」ではなく「各口座」に目を付けた）、見つかれば最も強い保証が得られます。

::: info 「強くすると証明しやすくなる」
示したい性質より強い性質のほうが帰納的になりやすい、というのは数学的帰納法でもよく知られた現象です。帰納法の仮定が強いほど、次のステップで使える情報が多くなるからです。「示したいこと」をそのまま帰納法にかけて詰まったら、「それを成り立たせている、もっと細かい理由」を探して条件に加えます。
:::

## 6.5 4 つの方法の使い分け

第3章の表を、この章で使ったコマンドで埋め直します。

| 方法 | コマンド | 「問題なし」の意味 | 向いている場面 |
| :--- | :--- | :--- | :--- |
| ランダムシミュレーション | `quint run` | 試した振る舞いには問題がない | 書きながら、手早くバグを探す |
| 有界モデル検査 | `quint verify` | N ステップ以内のすべての振る舞いに問題がない | 値の組み合わせが膨大なときに、網羅的に探す |
| 全状態探索 | `quint verify --backend=tlc` | 小さな模型のすべての到達可能な状態に問題がない | 範囲を絞った模型で、ステップ数の制限なく確かめる |
| 帰納的不変条件 | `quint verify --inductive-invariant=...` | 何ステップ先でも問題がない | 設計が固まった後、最も強い保証がほしいとき |

どの方法でも、報告される反例は仕様の上で本物です（健全性）。違うのは「問題なし」の強さ（完全性）と、そのためにかかる計算時間や人の手間です。

---

<script setup>
const ex6_1 = {
  title: '演習 6.1：手数料のバグを直し、モデル検査で確かめる',
  prompt: '6.1 節の bank_fee の canWithdraw を直して、quint verify（3 ステップまで）で反例が出ないようにしてください。',
  prelude: 'bank_model',
  cmd: 'verify --max-steps=3',
  starterCode: `module ex6_1 {
  import bank_model.*

  pure def fee(amount: int): int = (amount + 99) / 100

  /// TODO: 実際の引き落としと同じ手数料で確認する
  pure def canWithdraw(b: Balances, a: Account, amount: int): bool =
    amount > 0 and b.get(a) >= amount + amount / 100

  var balances: Balances

  action init = balances' = openAll(ACCOUNTS)

  action deposit(a: Account, amount: int): bool = all {
    amount > 0,
    balances' = balances.credit(a, amount),
  }

  action withdraw(a: Account, amount: int): bool = all {
    canWithdraw(balances, a, amount),
    balances' = balances.debit(a, amount + fee(amount)),
  }

  action step = {
    nondet a = ACCOUNTS.oneOf()
    nondet amount = 1.to(1000000).oneOf()
    any { deposit(a, amount), withdraw(a, amount) }
  }

  invariant noNegative = ACCOUNTS.forall(a => balances.get(a) >= 0)
}`,
  hint: '確認と引き落としで同じ関数 fee を使えば、端数処理の食い違いはなくなります。',
  solutionCode: `module ex6_1_solution {
  import bank_model.*

  pure def fee(amount: int): int = (amount + 99) / 100

  pure def canWithdraw(b: Balances, a: Account, amount: int): bool =
    amount > 0 and b.get(a) >= amount + fee(amount)

  var balances: Balances

  action init = balances' = openAll(ACCOUNTS)

  action deposit(a: Account, amount: int): bool = all {
    amount > 0,
    balances' = balances.credit(a, amount),
  }

  action withdraw(a: Account, amount: int): bool = all {
    canWithdraw(balances, a, amount),
    balances' = balances.debit(a, amount + fee(amount)),
  }

  action step = {
    nondet a = ACCOUNTS.oneOf()
    nondet amount = 1.to(1000000).oneOf()
    any { deposit(a, amount), withdraw(a, amount) }
  }

  invariant noNegative = ACCOUNTS.forall(a => balances.get(a) >= 0)
}`,
  solutionNote: '同じ計算を 2 か所に書くと、片方だけが変わってずれる、というのは実装でもよく起きることです。仕様の段階で「確認」と「実行」が同じ関数を使う形にしておくと、実装でもその形を写せます。',
}

const ex6_2 = {
  title: '演習 6.2：お金の保存則を帰納的不変条件で確かめる',
  prompt: '第5章の conservation（全口座の残高の合計 = 入金の合計 - 出金の合計）が、ステップ数に制限なく成り立つことを、帰納的不変条件で確かめます。indInv の TODO を埋めて、quint verify --inductive-invariant=indInv が通るようにしてください。',
  prelude: 'bank_model',
  cmd: 'verify --inductive-invariant=indInv',
  starterCode: `module ex6_2 {
  import bank_model.*

  var balances: Balances
  var netDeposits: int

  action init = all {
    balances' = openAll(ACCOUNTS),
    netDeposits' = 0,
  }

  action execute(tx: Tx): bool = all {
    canApply(balances, tx),
    balances' = applyTx(balances, tx),
    netDeposits' = netDeposits + delta(tx),
  }

  action step = {
    nondet a = ACCOUNTS.oneOf()
    nondet b = ACCOUNTS.oneOf()
    nondet n = 1.to(100).oneOf()
    any {
      execute(Deposit({ account: a, amount: n })),
      execute(Withdraw({ account: a, amount: n })),
      execute(Transfer({ src: a, dst: b, amount: n })),
    }
  }

  invariant conservation = total(balances) == netDeposits

  val indInv = and {
    balances.in(ACCOUNTS.setOfMaps(Int)),
    netDeposits.in(Int),
    true, // TODO
  }
}`,
  hint: 'conservation そのものが帰納的です。取引の前後で、total は delta(tx) だけ変わり、netDeposits も delta(tx) だけ変わるからです。true を total(balances) == netDeposits に置き換えます。',
  solutionCode: `module ex6_2_solution {
  import bank_model.*

  var balances: Balances
  var netDeposits: int

  action init = all {
    balances' = openAll(ACCOUNTS),
    netDeposits' = 0,
  }

  action execute(tx: Tx): bool = all {
    canApply(balances, tx),
    balances' = applyTx(balances, tx),
    netDeposits' = netDeposits + delta(tx),
  }

  action step = {
    nondet a = ACCOUNTS.oneOf()
    nondet b = ACCOUNTS.oneOf()
    nondet n = 1.to(100).oneOf()
    any {
      execute(Deposit({ account: a, amount: n })),
      execute(Withdraw({ account: a, amount: n })),
      execute(Transfer({ src: a, dst: b, amount: n })),
    }
  }

  invariant conservation = total(balances) == netDeposits

  val indInv = and {
    balances.in(ACCOUNTS.setOfMaps(Int)),
    netDeposits.in(Int),
    total(balances) == netDeposits,
  }
}`,
  solutionNote: '雛形の indInv（true）は、それ自体は帰納的ですが、[3/3] の「indInv が conservation を導くか」で反例が出ます。帰納的であることと、示したい性質を導けることの両方が必要です。',
}
</script>

## 章末ハンズオン演習

<ExerciseBox v-bind="ex6_1" />

<ExerciseBox v-bind="ex6_2" />

---

## まとめ

- `quint run` は確率的な探索なので、条件に当てはまる値がまれなバグを見逃すことがある。
- `quint verify`（Apalache）は、N ステップ以内のすべての振る舞いを、値を未知数のまま論理式にして調べる（有界モデル検査）。
- `quint verify --backend=tlc` は、有限の模型の到達可能な状態をすべて数え上げる。反例は最短で、アクションの名前と引数が表示される。
- 帰納的不変条件は「初期状態で成り立つ」と「成り立つどんな状態からも 1 ステップで保たれる」を示し、長さに制限なく性質を保証する。示したい性質より強い条件が必要になることがある。

ここまでは、1 つの操作が 1 ステップで完了する銀行を扱ってきました。次の [第7章：並行性とインターリーブ](/chapters/07-concurrency) では、**複数の ATM が同時に、何手順かに分けて**処理を進める銀行を書き、競合状態を Quint に見つけさせます。
