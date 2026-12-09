# 第5章：不変条件とランダムシミュレーション

第4章で銀行の状態機械が動くようになりました。この章では、「何が起きてはいけないか」を**不変条件**として書き、`quint run` に**不変条件を破る振る舞い（反例）**を探させます。Quint が見つけた反例トレースを 1 ステップずつ読み、バグの原因を突き止める練習をします。

## 5.1 不変条件を書く

不変条件は、**到達しうるすべての状態で成り立つべき条件**です。Quint では `invariant` で宣言します。第4章の `bank_v1` に、2 つの不変条件を加えましょう。

```quint play:bank_model cmd="run"
module bank_safe {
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

  /// どの口座の残高も 0 以上
  invariant noNegative = ACCOUNTS.forall(a => balances.get(a) >= 0)

  /// 全口座の残高の合計は、入金の合計 - 出金の合計に等しい（お金が消えも湧きもしない）
  invariant conservation = total(balances) == netDeposits
}
```

```text
$ quint run bank_safe.qnt
An example execution:

[State 0]
{ balances: Map("alice" -> 0, "bob" -> 0, "carol" -> 0), netDeposits: 0 }

[State 1]
{ balances: Map("alice" -> 0, "bob" -> 0, "carol" -> 64), netDeposits: 64 }

...（20 ステップ分の例が続く）...

[ok] No violation found (1203ms at 8313 traces/second).
Checked invariants: noNegative, conservation
Trace length statistics: max=21, min=21, average=21.00
You may increase --max-samples and --max-steps.
```

- `invariant 名前 = 式` は、状態変数を読む `val` の一種です。演習 2.1 の `allAtLeast(b, 0)` のような、状態についての真偽値の式を書きます。
- `quint run` は、モジュールで宣言した**すべての `invariant` を自動で検査**します。問題がないときも、最初に「振る舞いの例」を 1 本表示します。既定では、`init` から `step` を 20 回繰り返す振る舞いを最大 1 万本作り、そのすべての状態で不変条件を確かめます。
- `[ok] No violation found` は「**試した 1 万本の振る舞いでは**不変条件が破れなかった」という意味です（第3章で見たとおり、「バグがない」とまでは言えません）。

## 5.2 バグを仕込んで、Quint に見つけさせる

ここで、ありがちな設計判断をしてみます。「残高の確認は ATM の画面側でしているので、銀行のサーバー側では省略してよい」。`execute` からガードの `canApply` を消したものが次の仕様です。

```quint play:bank_model cmd="run" expect="fail"
module bank_atm {
  import bank_model.*

  var balances: Balances
  var netDeposits: int

  action init = all {
    balances' = openAll(ACCOUNTS),
    netDeposits' = 0,
  }

  /// 残高の確認は ATM の画面側でしているので、ここでは省略した（つもり）
  action execute(tx: Tx): bool = all {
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

  invariant noNegative = ACCOUNTS.forall(a => balances.get(a) >= 0)
  invariant conservation = total(balances) == netDeposits
}
```

`quint run` を実行すると、すぐに反例が見つかります。

```text
$ quint run bank_atm.qnt --seed=0x1
An example execution:

[State 0]
{ balances: Map("alice" -> 0, "bob" -> 0, "carol" -> 0), netDeposits: 0 }

[State 1]
{ balances: Map("alice" -> 0, "bob" -> 0, "carol" -> 89), netDeposits: 89 }

[State 2]
{ balances: Map("alice" -> 0, "bob" -> -79, "carol" -> 168), netDeposits: 89 }

[violation] Found an issue (13ms at 77 traces/second).
  ❌ noNegative
Use --verbosity=3 to show executions.
Use --seed=0x1 --backend=rust to reproduce.
error: Invariant violated
```

出力は**不変条件が破れた状態で終わるトレース**です。最後の `❌ noNegative` が、どの不変条件が破れたかを示しています。1 ステップずつ読んでみましょう。

<TraceStep v-bind="traceAtm" />

ATM の画面で確認していても、**銀行のサーバーにとって ATM は「何を送ってくるか分からない外側」**です。仕様のアクションは、外側から来うるすべての要求について、サーバーが何をするかを書くものなので、ガードを省けば「どんな要求でも通る」ことになります。

::: tip 実行のたびに違う反例が出る
`quint run` は乱数で振る舞いを作るので、実行するたびに違う反例が出ることがあります。上の出力は `--seed=0x1` を付けて実行したものです。同じバージョンの Quint なら、同じ seed で同じ反例が出ます。
:::

## 5.3 反例の再現と、出力の調整

`quint run` のよく使うオプションをまとめます。

| オプション | 意味 |
| :--- | :--- |
| `--seed=0x...` | 乱数の種を指定して、同じ探索を再現する。指定すると、試す振る舞いの本数の既定が 1 本になる |
| `--max-samples=N` | 試す振る舞いの本数（既定 10000） |
| `--max-steps=N` | 1 本の振る舞いの最大ステップ数（既定 20） |
| `--invariant=式` / `--invariants=名前 ...` | 宣言した不変条件の代わりに、指定したものだけを検査する |
| `--mbt` | 各状態で実行されたアクションの名前と、`nondet` で選ばれた値を表示する |
| `--verbosity=3` | 探索の途中経過も表示する |

`--mbt` を付けると、どのアクションで何が選ばれたかが分かります。

```text
$ quint run bank_atm.qnt --seed=0x1 --mbt
...
[State 2]
{
  balances: Map("alice" -> 0, "bob" -> -79, "carol" -> 168),
  mbt::actionTaken: "execute",
  mbt::nondetPicks: { a: Some("bob"), b: Some("carol"), n: Some(79) },
  netDeposits: 89
}
```

`a` が `"bob"`、`b` が `"carol"`、`n` が 79 なので、bob から carol への 79 の送金だったと分かります。`actionTaken` はアクションの名前なので、**預け入れ・引き出し・送金を別々の名前のアクションにしておくと、反例がさらに読みやすくなります**。次の節ではそうしてみます。

## 5.4 お金が湧くバグ

次は、もう少し気づきにくいバグです。預け入れ・引き出し・送金を別々のアクションにし、送金を「送金元の残高を減らし、送金先の残高を増やす」と素直に書きました。残高の確認もしています。

```quint play:bank_model cmd="run" expect="fail"
module bank_v2 {
  import bank_model.*

  var balances: Balances
  var netDeposits: int

  action init = all {
    balances' = openAll(ACCOUNTS),
    netDeposits' = 0,
  }

  action deposit(a: Account, n: int): bool = all {
    n > 0,
    balances' = balances.credit(a, n),
    netDeposits' = netDeposits + n,
  }

  action withdraw(a: Account, n: int): bool = all {
    n > 0,
    balances.get(a) >= n,
    balances' = balances.debit(a, n),
    netDeposits' = netDeposits - n,
  }

  /// 送金：送金元と送金先の残高をそれぞれ書き換える
  action transfer(src: Account, dst: Account, n: int): bool = all {
    n > 0,
    balances.get(src) >= n,
    balances' = balances
      .set(src, balances.get(src) - n)
      .set(dst, balances.get(dst) + n),
    netDeposits' = netDeposits,
  }

  action step = {
    nondet a = ACCOUNTS.oneOf()
    nondet b = ACCOUNTS.oneOf()
    nondet n = 1.to(100).oneOf()
    any { deposit(a, n), withdraw(a, n), transfer(a, b, n) }
  }

  invariant noNegative = ACCOUNTS.forall(a => balances.get(a) >= 0)
  invariant conservation = total(balances) == netDeposits
}
```

```text
$ quint run bank_v2.qnt --seed=0x19 --mbt
...
[violation] Found an issue (25ms at 40 traces/second).
  ❌ conservation
```

今度は `conservation`（お金が消えも湧きもしない）が破れました。

<TraceStep v-bind="traceSelf" />

原因は、**送金元と送金先が同じ口座**のときの計算です。`balances.get(src)` と `balances.get(dst)` は、どちらも**書き換える前の**残高（129）を読んでいます。先に `src` を 129 - 89 = 40 にしても、次の `.set(dst, ...)` が同じ口座を 129 + 89 = 218 で上書きするので、引いた分が消えて足した分だけが残ります。

これは実装でもよく起きるバグです。2 つの値を**先に読んでおいて、後でまとめて書き戻す**コードは、2 つが同じものを指していたときに壊れます。直し方は 2 通りあります。

- 業務ルールとして**自分への送金を禁止**する（`src != dst` をガードに加える）。`bank_model` の `canApply` はこちらです。
- **書き換えた結果を次の計算に使う**（`balances.debit(src, n).credit(dst, n)`）。`bank_model` の `applyTx` はこちらで、自分への送金でも総額は変わりません。

`bank_model` は両方をしているので、第4章の `bank_v1` ではこのバグが起きませんでした。

## 5.5 空振りを防ぐ：`observation`

不変条件が成り立っていても、安心するのはまだ早いことがあります。次の仕様は、預け入れのガードを `n > 0` と書くつもりで `n < 0` と書き間違えたものです。

```quint play:bank_model cmd="run; run --observation=someoneHasMoney" expect="ok; fail"
module bank_typo {
  import bank_model.*

  var balances: Balances

  action init = balances' = openAll(ACCOUNTS)

  action deposit(a: Account, n: int): bool = all {
    n < 0, // 本当は n > 0 と書きたかった
    balances' = balances.credit(a, n),
  }

  action withdraw(a: Account, n: int): bool = all {
    n > 0,
    balances.get(a) >= n,
    balances' = balances.debit(a, n),
  }

  action step = {
    nondet a = ACCOUNTS.oneOf()
    nondet n = 1.to(100).oneOf()
    any { deposit(a, n), withdraw(a, n) }
  }

  invariant noNegative = ACCOUNTS.forall(a => balances.get(a) >= 0)

  /// 誰かの残高が正になる状態に到達できるか
  observation someoneHasMoney = ACCOUNTS.exists(a => balances.get(a) > 0)
}
```

`n` は 1 から 100 なので `n < 0` は決して成り立たず、預け入れは一度も起きません。残高は 0 のままなので引き出しもできず、**何も起きない銀行**になっています。それでも `noNegative` は成り立ちます。第3章で見た「安全性だけでは何もしない仕様を排除できない」の実例です。

このような空振りを見つけるのが `observation` です。`observation 名前 = 式` は「**この条件を満たす状態に到達できるはず**」という期待を表し、`quint run` は各 `observation` に到達した振る舞いの数を報告します。

```text
$ quint run bank_typo.qnt
An example execution:

[State 0] { balances: Map("alice" -> 0, "bob" -> 0, "carol" -> 0) }

[warning] No violation found, but no trace reached someoneHasMoney (25ms at 400000 traces/second).
Checked invariants: noNegative
Trace length statistics: max=1, min=1, average=1.00
Observations:
someoneHasMoney was observed in 0 trace(s) out of 10000 explored (0.00%)
```

- 不変条件は破れていませんが、`[warning]` で「どの振る舞いも `someoneHasMoney` に到達しなかった」と教えてくれます。
- `Trace length statistics: max=1` にも注目してください。振る舞いの長さがすべて 1 で、**最初の状態から一歩も進めていない**ことが分かります（どのアクションも実行できない状態をデッドロックと呼びます）。
- `--observation=someoneHasMoney` を付けると、到達できなかったときに**失敗**として扱われます。CI で検査するときはこちらを使います。

::: tip 不変条件と observation は対で書く
不変条件は「悪い状態に行かない」、observation は「良い状態に行ける」を表します。新しい不変条件を書いたら、その不変条件が**本当に試される状況**（残高が正になる、送金が起きる、など）を observation として書いておくと、空振りに気づけます。
:::

---

<script setup>
const traceAtm = {
  title: 'ガードを省いた ATM：残高の確認なしの送金',
  command: 'quint run bank_atm.qnt --seed=0x1',
  steps: [
    {
      action: 'init',
      state: { balances: 'Map("alice" -> 0, "bob" -> 0, "carol" -> 0)', netDeposits: '0' },
      note: '初期状態です。全口座の残高が 0、入出金の差も 0 です。',
    },
    {
      action: 'execute(Deposit({ account: "carol", amount: 89 }))',
      state: { balances: 'Map("alice" -> 0, "bob" -> 0, "carol" -> 89)', netDeposits: '89' },
      note: 'carol が 89 を預け入れました。balances と netDeposits がどちらも 89 増えています（黄色）。ここまでは問題ありません。',
    },
    {
      action: 'execute(Transfer({ src: "bob", dst: "carol", amount: 79 }))',
      state: { balances: 'Map("alice" -> 0, "bob" -> -79, "carol" -> 168)', netDeposits: '89' },
      violated: ['noNegative'],
      note: '残高 0 の bob から carol へ 79 の送金が通ってしまいました。bob の残高が -79 になり、noNegative が破れています。netDeposits は変わらず、合計（-79 + 168 = 89）も合っているので、conservation は成り立っていることにも注目してください。破れたのは「残高の確認」だけです。',
    },
  ],
}

const traceSelf = {
  title: '自分自身への送金で、お金が湧く',
  command: 'quint run bank_v2.qnt --seed=0x19 --mbt',
  steps: [
    {
      action: 'init',
      state: { balances: 'Map("alice" -> 0, "bob" -> 0, "carol" -> 0)', netDeposits: '0' },
      note: '初期状態です。',
    },
    {
      action: 'deposit("alice", 64)',
      state: { balances: 'Map("alice" -> 64, "bob" -> 0, "carol" -> 0)', netDeposits: '64' },
      note: 'alice が 64 を預け入れました。',
    },
    {
      action: 'deposit("alice", 65)',
      state: { balances: 'Map("alice" -> 129, "bob" -> 0, "carol" -> 0)', netDeposits: '129' },
      note: 'alice がさらに 65 を預け入れ、残高は 129 です。合計 129 と netDeposits 129 が一致しています。',
    },
    {
      action: 'transfer("alice", "alice", 89)',
      state: { balances: 'Map("alice" -> 218, "bob" -> 0, "carol" -> 0)', netDeposits: '129' },
      violated: ['conservation'],
      note: '--mbt の表示では a も b も "alice" で、alice から alice への送金です。残高は変わらないはずが 218（= 129 + 89）に増え、netDeposits 129 と合わなくなりました。src と dst の両方で「書き換える前の 129」を読んでいるため、後の .set が前の .set を上書きしています。',
    },
  ],
}

const ex5_1 = {
  title: '演習 5.1：お金が湧くバグを直す',
  prompt: '5.4 節の bank_v2 の transfer を直して、quint run で conservation が破れないようにしてください。直し方は 2 通りあります（自分への送金を禁止する／書き換えた結果を次の計算に使う）。どちらでも構いません。',
  prelude: 'bank_model',
  cmd: 'run',
  starterCode: `module ex5_1 {
  import bank_model.*

  var balances: Balances
  var netDeposits: int

  action init = all {
    balances' = openAll(ACCOUNTS),
    netDeposits' = 0,
  }

  action deposit(a: Account, n: int): bool = all {
    n > 0,
    balances' = balances.credit(a, n),
    netDeposits' = netDeposits + n,
  }

  action withdraw(a: Account, n: int): bool = all {
    n > 0,
    balances.get(a) >= n,
    balances' = balances.debit(a, n),
    netDeposits' = netDeposits - n,
  }

  // TODO: 自分自身への送金で、お金が湧かないようにする
  action transfer(src: Account, dst: Account, n: int): bool = all {
    n > 0,
    balances.get(src) >= n,
    balances' = balances
      .set(src, balances.get(src) - n)
      .set(dst, balances.get(dst) + n),
    netDeposits' = netDeposits,
  }

  action step = {
    nondet a = ACCOUNTS.oneOf()
    nondet b = ACCOUNTS.oneOf()
    nondet n = 1.to(100).oneOf()
    any { deposit(a, n), withdraw(a, n), transfer(a, b, n) }
  }

  invariant noNegative = ACCOUNTS.forall(a => balances.get(a) >= 0)
  invariant conservation = total(balances) == netDeposits
}`,
  hint: 'ガードに src != dst を足すか、balances\' = balances.debit(src, n).credit(dst, n) のように「減らした結果に対して増やす」形にします。',
  solutionCode: `module ex5_1_solution {
  import bank_model.*

  var balances: Balances
  var netDeposits: int

  action init = all {
    balances' = openAll(ACCOUNTS),
    netDeposits' = 0,
  }

  action deposit(a: Account, n: int): bool = all {
    n > 0,
    balances' = balances.credit(a, n),
    netDeposits' = netDeposits + n,
  }

  action withdraw(a: Account, n: int): bool = all {
    n > 0,
    balances.get(a) >= n,
    balances' = balances.debit(a, n),
    netDeposits' = netDeposits - n,
  }

  action transfer(src: Account, dst: Account, n: int): bool = all {
    n > 0,
    src != dst,
    balances.get(src) >= n,
    balances' = balances.debit(src, n).credit(dst, n),
    netDeposits' = netDeposits,
  }

  action step = {
    nondet a = ACCOUNTS.oneOf()
    nondet b = ACCOUNTS.oneOf()
    nondet n = 1.to(100).oneOf()
    any { deposit(a, n), withdraw(a, n), transfer(a, b, n) }
  }

  invariant noNegative = ACCOUNTS.forall(a => balances.get(a) >= 0)
  invariant conservation = total(balances) == netDeposits
}`,
  solutionNote: '解答例では両方の直し方を入れています。どちらか一方だけでも conservation は守られます。「自分への送金を禁止する」はルールで防ぐ直し方、「書き換えた結果を使う」は計算そのものを正しくする直し方で、後者のほうが他の場所に同じバグを作りにくくなります。',
}

const ex5_2 = {
  title: '演習 5.2：1 日の引き出し上限を不変条件で守る',
  prompt: '演習 4.2 の「1 日の引き出し上限」に、上限の確認を間違えた仕様を用意しました。\n1) 不変条件 withinLimit（どの口座も、今日の引き出しの合計が LIMIT 以下）を書く。quint run で反例が出ることを確かめる。\n2) 反例を読んで withdraw のガードを直し、quint run が通るようにする。',
  prelude: 'bank_model',
  cmd: 'run',
  starterCode: `module ex5_2 {
  import bank_model.*

  pure val LIMIT = 100

  var balances: Balances
  var withdrawnToday: Account -> int

  action init = all {
    balances' = ACCOUNTS.mapBy(_ => 500),
    withdrawnToday' = ACCOUNTS.mapBy(_ => 0),
  }

  action withdraw(a: Account, n: int): bool = all {
    canApply(balances, Withdraw({ account: a, amount: n })),
    n <= LIMIT, // 上限の確認（のつもり）
    balances' = balances.debit(a, n),
    withdrawnToday' = withdrawnToday.setBy(a, x => x + n),
  }

  action newDay: bool = all {
    balances' = balances,
    withdrawnToday' = ACCOUNTS.mapBy(_ => 0),
  }

  action step = {
    nondet a = ACCOUNTS.oneOf()
    nondet n = 1.to(100).oneOf()
    any { withdraw(a, n), newDay }
  }

  invariant withinLimit = false // TODO

  observation someoneWithdrew = ACCOUNTS.exists(a => withdrawnToday.get(a) > 0)
}`,
  hint: '不変条件は ACCOUNTS.forall(a => withdrawnToday.get(a) <= LIMIT) です。反例では、同じ日に同じ口座から 2 回引き出して合計が 100 を超えるはずです。ガードは withdrawnToday.get(a) + n <= LIMIT にします。',
  solutionCode: `module ex5_2_solution {
  import bank_model.*

  pure val LIMIT = 100

  var balances: Balances
  var withdrawnToday: Account -> int

  action init = all {
    balances' = ACCOUNTS.mapBy(_ => 500),
    withdrawnToday' = ACCOUNTS.mapBy(_ => 0),
  }

  action withdraw(a: Account, n: int): bool = all {
    canApply(balances, Withdraw({ account: a, amount: n })),
    withdrawnToday.get(a) + n <= LIMIT,
    balances' = balances.debit(a, n),
    withdrawnToday' = withdrawnToday.setBy(a, x => x + n),
  }

  action newDay: bool = all {
    balances' = balances,
    withdrawnToday' = ACCOUNTS.mapBy(_ => 0),
  }

  action step = {
    nondet a = ACCOUNTS.oneOf()
    nondet n = 1.to(100).oneOf()
    any { withdraw(a, n), newDay }
  }

  invariant withinLimit = ACCOUNTS.forall(a => withdrawnToday.get(a) <= LIMIT)

  observation someoneWithdrew = ACCOUNTS.exists(a => withdrawnToday.get(a) > 0)
}`,
  solutionNote: '元のガード n <= LIMIT は「1 回の引き出し」の上限で、「1 日の合計」の上限ではありませんでした。ルールの文章（1 日の合計が上限以下）をそのまま不変条件に書くと、実装したつもりのガードとのずれが反例として現れます。',
}
</script>

## 章末ハンズオン演習

<ExerciseBox v-bind="ex5_1" />

<ExerciseBox v-bind="ex5_2" />

---

## まとめ

- 不変条件は `invariant 名前 = 式` で宣言し、`quint run` が自動で検査する。破れたときは、不変条件が破れた状態で終わる反例トレースが表示される。
- 反例は「どのアクションで、どの変数が、どう変わったか」を 1 ステップずつ読む。`--seed` で再現し、`--mbt` で実行されたアクションと選ばれた値を見る。
- 「先に読んでおいて後で書き戻す」計算は、2 つが同じものを指したときに壊れる。仕様の段階でこうしたバグが見つかる。
- 不変条件だけでは何もしない仕様を見逃す。`observation` で「良い状態に到達できること」を確かめる。

ここまでの `quint run` は、ランダムに選んだ振る舞いを調べるだけでした。次の [第6章：モデル検査で網羅的に確かめる](/chapters/06-model-checking) では、`quint run` では見つけにくいバグを、`quint verify` で網羅的に探します。
