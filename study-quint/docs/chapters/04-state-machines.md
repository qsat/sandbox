# 第4章：Quint の状態機械

第3章で、振る舞いは「状態」「初期状態」「遷移」で書けることを学びました。この章では、それを Quint のコードで書きます。第2章の `bank_model` を使って、**預け入れ・引き出し・送金ができる銀行の状態機械**を作り、REPL で 1 ステップずつ動かしてみます。

## 4.1 状態変数と初期状態

状態を持つには、モジュールに**状態変数**を `var` で宣言します。

```quint play:bank_model
module bank_v0 {
  import bank_model.*

  /// 口座ごとの残高
  var balances: Balances

  /// 初期状態：全口座の残高が 0
  action init = balances' = openAll(ACCOUNTS)

  /// 遷移：とりあえず「何も変わらない」だけ
  action step = balances' = balances
}
```

- `import bank_model.*` で、第2章のモジュールの定義（`Balances`、`openAll` など）を使えるようにします。ダウンロードしたファイルには `bank_model` が自動で付いています。
- `var balances: Balances` が状態変数です。TypeScript のクラスのフィールドに近いものですが、**値を書き換える代入文はありません**。
- `balances'`（プライム付き）は「**次の状態での** `balances` の値」を表します。`balances' = openAll(ACCOUNTS)` は「次の状態では、`balances` は全口座 0 のマップである」という**条件**です。
- `init` と `step` は特別な名前で、Quint は `init` で初期状態を作り、`step` を繰り返して状態を進めます。

## 4.2 アクション：「次の状態」についての条件

預け入れや送金のような操作は `action` で書きます。ここで、合計の入金額から出金額を引いた値 `netDeposits` も状態変数として持つことにします（第5章でこれを使って「お金が消えたり増えたりしていないか」を確かめます）。

```quint play:bank_model cmd="run --max-samples=100"
module bank_v1 {
  import bank_model.*

  var balances: Balances
  /// これまでの入金の合計 - 出金の合計
  var netDeposits: int

  action init = all {
    balances' = openAll(ACCOUNTS),
    netDeposits' = 0,
  }

  /// 取引を 1 つ実行する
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
}
```

`execute` を詳しく見ましょう。

- `all { A, B, C }` は「A **かつ** B **かつ** C」です。アクションは、**現在の状態と次の状態についての条件**を `and` でつないだものです。
- 1 行目の `canApply(balances, tx)` は次の状態に触れない条件で、**ガード**と呼びます。ガードが `false` のとき、このアクションは**実行できません**（その状態からは、この遷移は存在しない）。
- 2 行目と 3 行目は、それぞれの状態変数の次の値を決めます。
- アクションの型は `bool` です。アクションは「実行できたか（条件が満たせたか）」という真偽値を返す、と考えてください。

TypeScript で書くなら、次のようなイメージです。ただし Quint では、ガードが偽のときに例外を投げるのではなく、「**その遷移は起こらない**」という意味になります。

```ts
function execute(state: State, tx: Tx): State | undefined {
  if (!canApply(state.balances, tx)) return undefined  // この遷移は起こらない
  return {
    balances: applyTx(state.balances, tx),
    netDeposits: state.netDeposits + delta(tx),
  }
}
```

## 4.3 非決定性：`nondet` と `any`

`step` が、第3章で学んだ**非決定性**を表しています。

- `nondet a = ACCOUNTS.oneOf()` は「`a` は `ACCOUNTS` の**どれか 1 つ**」という意味です。どれが選ばれるかは決めません。
- `any { A, B, C }` は「A **または** B **または** C のどれか 1 つ」です。実行できない（ガードが偽の）アクションは選ばれません。

つまり `step` は、「どれかの口座 `a`、`b` と、1 から 100 のどれかの金額 `n` について、預け入れ・引き出し・送金のどれかを実行する」という遷移です。**利用者が何をするかは分からない**ことを、そのまま書いています。

::: tip `any` は `or`、`all` は `and`
`all { ... }` と `any { ... }` は、アクション用の `and` と `or` です。中身を縦に並べて書けるので、条件が多いアクションでも読みやすく書けます。
:::

## 4.4 REPL で 1 ステップずつ動かす

REPL に `bank_v1` を読み込んで、アクションを手で実行してみましょう。アクションを入力すると、実行できたかどうか（`true` / `false`）と、**変わった変数**が表示されます。

```quint repl module="bank_v1"
>>> init
true
{ balances: Map("alice" -> 0, "bob" -> 0, "carol" -> 0), netDeposits: 0 }
>>> execute(Deposit({ account: "alice", amount: 50 }))
true
{
  balances: Map("alice" -> 0 => 50, "bob" -> 0, "carol" -> 0),
  netDeposits: 0 => 50
}
>>> execute(Withdraw({ account: "bob", amount: 10 }))
false
>>> balances
Map("alice" -> 50, "bob" -> 0, "carol" -> 0)
```

- `0 => 50` は「0 から 50 に変わった」という意味です。
- bob の残高は 0 なので、引き出しはガードで止められて `false` になり、状態は変わりません。

REPL で打った操作の列は、そのまま**テスト**として書けます。`then` でアクションをつなぎ、`expect` で最後の状態についての条件を書きます。

```quint play:bank_model with="bank_v1" cmd="test"
module bank_v1_test {
  import bank_model.*
  import bank_v1.*

  run depositTest =
    init
      .then(execute(Deposit({ account: "alice", amount: 50 })))
      .then(execute(Transfer({ src: "alice", dst: "bob", amount: 20 })))
      .expect(balances == Map("alice" -> 30, "bob" -> 20, "carol" -> 0))

  run overdraftTest =
    init
      .then(execute(Withdraw({ account: "bob", amount: 10 })))
      .fail()
}
```

`overdraftTest` の `.fail()` は「このアクションの列は**実行できないはず**」という意味です。`run` を使ったテストの書き方は第9章でまとめて扱います。

::: tip 別のモジュールを読み込むテスト
`bank_v1_test` は `import bank_v1.*` で 4.2 節のモジュールを読み込んでいます。テスト用のモジュールを分けておくと、仕様の本体にテストが混ざりません。なお、`import` は推移的ではないので、`Deposit` などを使うには `bank_model` も読み込む必要があります。このコードブロックからダウンロードするファイルには `bank_v1` も含まれているので、そのまま `quint test bank_v1_test.qnt` で実行できます。
:::
## 4.5 `quint run` で動かしてみる

REPL では人が操作を選びましたが、`quint run` は `init` と `step` を使って、**操作をランダムに選びながら**状態を進めます。`--mbt` を付けると、各状態でどのアクションが実行され、`nondet` で何が選ばれたかも表示されます。

```text
$ quint run bank_v1.qnt --max-steps=3 --max-samples=1 --mbt
An example execution:

[State 0]
{
  balances: Map("alice" -> 0, "bob" -> 0, "carol" -> 0),
  mbt::actionTaken: "init",
  mbt::nondetPicks: { a: None, b: None, n: None },
  netDeposits: 0
}

[State 1]
{
  balances: Map("alice" -> 0, "bob" -> 81, "carol" -> 0),
  mbt::actionTaken: "execute",
  mbt::nondetPicks: { a: Some("bob"), b: Some("bob"), n: Some(81) },
  netDeposits: 81
}

[State 2]
{
  balances: Map("alice" -> 0, "bob" -> 154, "carol" -> 0),
  mbt::actionTaken: "execute",
  mbt::nondetPicks: { a: Some("bob"), b: Some("carol"), n: Some(73) },
  netDeposits: 154
}
...
```

乱数で選ぶので、実行するたびに違う振る舞いが表示されます。まだ「何が起きてはいけないか」を書いていないので、これは単に「起こりうる振る舞いの例」を眺めているだけです。第5章で不変条件を書くと、`quint run` はこの振る舞いを 1 万本作り、不変条件が破れるものを探すようになります。

## 4.6 すべての変数に次の値を与える

状態変数が複数あるとき、**どのアクションも、すべての状態変数の次の値を決めなければなりません**。変えない変数にも `x' = x` と書きます。これを書き忘れると、エフェクト検査がエラーにします。

```quint play typecheck="fail"
module forgetFrame {
  var x: int
  var y: int

  action init = all { x' = 0, y' = 0 }
  action incX = x' = x + 1                 // y' を書き忘れている
  action incY = all { x' = x, y' = y + 1 }
  action step = any { incX, incY }
}
```

```text
$ quint typecheck forgetFrame.qnt
Error [QNT000]: Expected [x] and [x,y] to be the same
```

`incX` は `x` だけ、`incY` は `x` と `y` を更新するので、「`any` のどちらを選んでも同じ変数を更新する」という約束が破れています。

::: info なぜ「変えない」と書く必要があるのか
TypeScript のオブジェクトなら、書き換えなかったフィールドは自然に元の値のままです。しかし Quint のアクションは「次の状態についての条件」なので、`y'` について何も書かなければ「次の `y` は**何でもよい**」と読めてしまいます。何でもよい変数を残したまま検査すると、ありえない反例が出たり、モデル検査器が扱えなくなったりします。そこで Quint は「すべての変数について、次の値を明示する」ことを求めます。これを**フレーム条件**と呼びます。
:::

---

<script setup>
const ex4_1 = {
  title: '演習 4.1：口座の凍結',
  prompt: '口座を凍結する機能を追加します。凍結された口座が関わる取引（預け入れ・引き出し・送金の送り手と受け手のどれか）は実行できないようにしてください。\n1) 取引に関わる口座の集合を返す accountsOf を実装する。\n2) execute のガードに「関わる口座がどれも凍結されていない」を加える。',
  prelude: 'bank_model',
  cmd: 'test',
  starterCode: `module ex4_1 {
  import bank_model.*

  var balances: Balances
  var frozen: Set[Account]

  /// 取引に関わる口座
  pure def accountsOf(tx: Tx): Set[Account] =
    Set() // TODO

  action init = all {
    balances' = openAll(ACCOUNTS),
    frozen' = Set(),
  }

  action freeze(a: Account): bool = all {
    not(frozen.contains(a)),
    frozen' = frozen.union(Set(a)),
    balances' = balances,
  }

  action execute(tx: Tx): bool = all {
    canApply(balances, tx),
    true, // TODO: 凍結された口座が関わる取引は実行しない
    balances' = applyTx(balances, tx),
    frozen' = frozen,
  }

  action step = {
    nondet a = ACCOUNTS.oneOf()
    nondet b = ACCOUNTS.oneOf()
    nondet n = 1.to(100).oneOf()
    any {
      freeze(a),
      execute(Deposit({ account: a, amount: n })),
      execute(Withdraw({ account: a, amount: n })),
      execute(Transfer({ src: a, dst: b, amount: n })),
    }
  }

  run accountsOfTest = all {
    assert(accountsOf(Deposit({ account: "alice", amount: 1 })) == Set("alice")),
    assert(accountsOf(Transfer({ src: "alice", dst: "bob", amount: 1 })) == Set("alice", "bob")),
  }

  run frozenWithdrawTest =
    init
      .then(execute(Deposit({ account: "alice", amount: 50 })))
      .then(freeze("alice"))
      .then(execute(Withdraw({ account: "alice", amount: 10 })))
      .fail()

  run frozenReceiverTest =
    init
      .then(execute(Deposit({ account: "alice", amount: 50 })))
      .then(freeze("bob"))
      .then(execute(Transfer({ src: "alice", dst: "bob", amount: 10 })))
      .fail()

  run otherAccountsTest =
    init
      .then(freeze("carol"))
      .then(execute(Deposit({ account: "alice", amount: 50 })))
      .then(execute(Transfer({ src: "alice", dst: "bob", amount: 10 })))
      .expect(balances == Map("alice" -> 40, "bob" -> 10, "carol" -> 0))
}`,
  hint: 'accountsOf は match で、Deposit(d) => Set(d.account)、Transfer(t) => Set(t.src, t.dst) のように書きます。ガードは accountsOf(tx).forall(a => not(frozen.contains(a))) です。',
  solutionCode: `module ex4_1_solution {
  import bank_model.*

  var balances: Balances
  var frozen: Set[Account]

  /// 取引に関わる口座
  pure def accountsOf(tx: Tx): Set[Account] = match tx {
    | Deposit(d) => Set(d.account)
    | Withdraw(w) => Set(w.account)
    | Transfer(t) => Set(t.src, t.dst)
  }

  action init = all {
    balances' = openAll(ACCOUNTS),
    frozen' = Set(),
  }

  action freeze(a: Account): bool = all {
    not(frozen.contains(a)),
    frozen' = frozen.union(Set(a)),
    balances' = balances,
  }

  action execute(tx: Tx): bool = all {
    canApply(balances, tx),
    accountsOf(tx).forall(a => not(frozen.contains(a))),
    balances' = applyTx(balances, tx),
    frozen' = frozen,
  }

  action step = {
    nondet a = ACCOUNTS.oneOf()
    nondet b = ACCOUNTS.oneOf()
    nondet n = 1.to(100).oneOf()
    any {
      freeze(a),
      execute(Deposit({ account: a, amount: n })),
      execute(Withdraw({ account: a, amount: n })),
      execute(Transfer({ src: a, dst: b, amount: n })),
    }
  }

  run accountsOfTest = all {
    assert(accountsOf(Deposit({ account: "alice", amount: 1 })) == Set("alice")),
    assert(accountsOf(Transfer({ src: "alice", dst: "bob", amount: 1 })) == Set("alice", "bob")),
  }

  run frozenWithdrawTest =
    init
      .then(execute(Deposit({ account: "alice", amount: 50 })))
      .then(freeze("alice"))
      .then(execute(Withdraw({ account: "alice", amount: 10 })))
      .fail()

  run frozenReceiverTest =
    init
      .then(execute(Deposit({ account: "alice", amount: 50 })))
      .then(freeze("bob"))
      .then(execute(Transfer({ src: "alice", dst: "bob", amount: 10 })))
      .fail()

  run otherAccountsTest =
    init
      .then(freeze("carol"))
      .then(execute(Deposit({ account: "alice", amount: 50 })))
      .then(execute(Transfer({ src: "alice", dst: "bob", amount: 10 })))
      .expect(balances == Map("alice" -> 40, "bob" -> 10, "carol" -> 0))
}`,
  solutionNote: 'freeze は balances を変えないので balances\' = balances と書き、execute は frozen を変えないので frozen\' = frozen と書いています（フレーム条件）。ガードを 1 行足すだけで「凍結口座の取引は起こらない」を表せるのが、アクションを条件として書く利点です。',
}

const ex4_2 = {
  title: '演習 4.2：1 日の引き出し上限',
  prompt: '口座ごとに「今日引き出した額」を記録し、1 日の引き出しの合計が LIMIT（100）を超える引き出しは実行できないようにします。日付が変わる newDay アクションで記録を 0 に戻します。withdraw と newDay の TODO を埋めてください。',
  prelude: 'bank_model',
  cmd: 'test',
  starterCode: `module ex4_2 {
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
    true, // TODO: 今日の引き出しの合計が LIMIT を超えないこと
    balances' = balances.debit(a, n),
    withdrawnToday' = withdrawnToday, // TODO: 今日引き出した額に n を足す
  }

  action newDay: bool = all {
    balances' = balances,
    withdrawnToday' = withdrawnToday, // TODO: 全口座を 0 に戻す
  }

  action step = {
    nondet a = ACCOUNTS.oneOf()
    nondet n = 1.to(100).oneOf()
    any { withdraw(a, n), newDay }
  }

  run withinLimitTest =
    init
      .then(withdraw("alice", 60))
      .then(withdraw("alice", 40))
      .expect(balances.get("alice") == 400)

  run overLimitTest =
    init
      .then(withdraw("alice", 60))
      .then(withdraw("alice", 60))
      .fail()

  run nextDayTest =
    init
      .then(withdraw("alice", 60))
      .then(newDay)
      .then(withdraw("alice", 60))
      .expect(balances.get("alice") == 380)
}`,
  hint: 'ガードは withdrawnToday.get(a) + n <= LIMIT、記録の更新は withdrawnToday.setBy(a, x => x + n)、newDay は ACCOUNTS.mapBy(_ => 0) です。',
  solutionCode: `module ex4_2_solution {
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

  run withinLimitTest =
    init
      .then(withdraw("alice", 60))
      .then(withdraw("alice", 40))
      .expect(balances.get("alice") == 400)

  run overLimitTest =
    init
      .then(withdraw("alice", 60))
      .then(withdraw("alice", 60))
      .fail()

  run nextDayTest =
    init
      .then(withdraw("alice", 60))
      .then(newDay)
      .then(withdraw("alice", 60))
      .expect(balances.get("alice") == 380)
}`,
  solutionNote: '「日付が変わる」のような時間の経過も、Quint ではアクションの 1 つとして書きます。newDay がいつ起きるかは決めず、step の any に入れておけば、「引き出しの途中で日付が変わる」振る舞いも含めて調べられます。',
}
</script>

## 章末ハンズオン演習

<ExerciseBox v-bind="ex4_1" />

<ExerciseBox v-bind="ex4_2" />

---

## まとめ

- 状態変数は `var` で宣言し、`x'` は次の状態での値を表す。`init` が初期状態、`step` が遷移を決める。
- アクションは「現在と次の状態についての条件」を `all`（かつ）でつないだもの。ガードが偽ならその遷移は起こらない。
- `nondet x = S.oneOf()` と `any { ... }` で、システムの外側が決める選択を非決定性として書く。
- REPL でアクションを実行すると、変わった変数が差分で表示される。操作の列は `run` と `then` / `expect` / `fail` でテストにできる。
- どのアクションもすべての状態変数の次の値を決める（変えない変数は `x' = x`）。

次の [第5章：不変条件とランダムシミュレーション](/chapters/05-simulation) では、「何が起きてはいけないか」を不変条件として書き、`quint run` にバグを探させます。
