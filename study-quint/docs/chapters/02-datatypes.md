# 第2章：データ型とコレクションで銀行をモデル化する

この章では、レコード・合併型・集合・マップ・リストを使って、**この教材を通して使い続ける「銀行」のドメインモデル**を作ります。

::: info なぜ銀行を「自作」するのか？
Quint の仕様を書くとき、いきなり状態機械から書き始めることもできます。しかし本教材では、あえて**最初に状態を持たない純粋なドメインモデル（`bank_model`）を作り、第4章以降の状態機械・並行処理・分散プロトコルの題材としてそのまま使い続けます**。理由は次の 2 つです。

1. 「口座」「残高」「取引」といった**ドメインの言葉を、先に型と関数で固める**ことで、後の章では「何が起こりうるか」（振る舞い）の記述に集中できる。
2. 後半で Quint が反例を見つけたとき、それが**ドメインのルールの穴**なのか、**並行性や通信の問題**なのかを切り分けやすくなる。

TypeScript や Java でいえば、先にドメイン層（エンティティと値オブジェクト）を作り、その上にアプリケーション層を載せる進め方です。
:::

## 2.1 レコードとタプル

複数の値をまとめるには**レコード**を使います。TypeScript のオブジェクトリテラルとほぼ同じ書き方です。

```quint repl
>>> val r = { account: "alice", amount: 10 }

>>> r.amount
10
>>> { ...r, amount: 20 }
{ account: "alice", amount: 20 }
>>> r.with("amount", 30)
{ account: "alice", amount: 30 }
```

- フィールドは `r.amount` で取り出します。
- 値は書き換えられません。一部のフィールドだけ変えた**新しいレコード**を作るには、`{ ...r, amount: 20 }`（スプレッド構文）か `r.with("amount", 30)` を使います。

型に名前を付けるには `type` を使います。

```quint play
module records {
  type Account = str
  type Entry = { account: Account, amount: int }

  pure val e: Entry = { account: "alice", amount: 10 }
  pure val pair: (Account, int) = ("bob", 5)
  pure val doubled: Entry = { ...e, amount: e.amount * 2 }
}
```

`(Account, int)` はタプル型で、`pair._1`, `pair._2` で要素を取り出します。名前のないレコードのようなものです。

## 2.2 合併型と `match`

「預け入れ」「引き出し」「送金」のように、**いくつかの種類のうちどれか 1 つ**を表すには合併型（sum type）を使います。TypeScript の判別共用体（discriminated union）、Java の `sealed interface` + `record` にあたります。

```quint play cmd="test"
module sumTypes {
  type Account = str

  type Tx =
    | Deposit({ account: Account, amount: int })
    | Withdraw({ account: Account, amount: int })
    | Transfer({ src: Account, dst: Account, amount: int })

  /// 取引の種類
  pure def kind(tx: Tx): str = match tx {
    | Deposit(_) => "deposit"
    | Withdraw(_) => "withdraw"
    | Transfer(_) => "transfer"
  }

  /// 取引の金額
  pure def amountOf(tx: Tx): int = match tx {
    | Deposit(d) => d.amount
    | Withdraw(w) => w.amount
    | Transfer(t) => t.amount
  }

  run kindTest = all {
    assert(kind(Deposit({ account: "alice", amount: 10 })) == "deposit"),
    assert(amountOf(Transfer({ src: "alice", dst: "bob", amount: 5 })) == 5),
  }
}
```

- `Deposit({ ... })` のように、種類の名前（**コンストラクタ**）に値を 1 つ持たせます。複数の値を持たせたいときはレコードを渡します。
- `match` は種類ごとに分岐する式です。**すべての種類を書かないと型エラー**になります。種類を増やしたときに、対応を書き忘れた `match` を型検査がすべて教えてくれます。
- `_` は「値を使わない」という印です。
- Quint の文字列は**比べることしかできません**（連結や部分文字列はありません）。仕様の中では、口座名のような「名前」として使います。

::: warning `to` や `from` は変数名に使えない
送金元・送金先を `from` / `to` と名付けたくなりますが、Quint では `to` は組み込みの関数（`1.to(5)` で 1 から 5 までの集合）、`from` は `import ... from` のキーワードです。この教材では `src` / `dst` を使います。
:::

## 2.3 集合（`Set`）

Quint で最もよく使うコレクションは集合です。数学の集合と同じく、**順序がなく、重複もありません**。

```quint repl
>>> Set(1, 2) == Set(2, 1, 1)
true
>>> Set(1, 2, 3).map(x => x * 10)
Set(10, 20, 30)
>>> Set(1, 2, 3).filter(x => x % 2 == 1).size()
2
>>> Set(1, 2, 3).exists(x => x > 2)
true
>>> Set(1, 2, 3).forall(x => x > 2)
false
>>> 3.in(1.to(5))
true
>>> Set(1, 2).union(Set(5))
Set(1, 2, 5)
>>> Set(1, 2, 3).exclude(Set(2))
Set(1, 3)
>>> Set(1, 2, 3).fold(0, (sum, x) => sum + x)
6
```

- `map` / `filter` は TypeScript の配列と同じ感覚で使えます。
- `exists` / `forall` は配列の `some` / `every` にあたります。後の章で不変条件（「**すべての**口座の残高が 0 以上」）を書くときの主役です。
- `1.to(5)` は 1 以上 5 以下の整数の集合です。
- `fold` は `reduce` にあたります。集合には順序がないので、**足し算のように順序によらない計算**に使います。

## 2.4 マップ（`a -> b`）

口座ごとの残高のように「キーから値への対応」を表すのがマップです。型は `str -> int` のように矢印で書きます。

```quint repl
>>> Set("alice", "bob").mapBy(a => 0)
Map("alice" -> 0, "bob" -> 0)
>>> Map("alice" -> 10, "bob" -> 5).setBy("bob", x => x * 2)
Map("alice" -> 10, "bob" -> 10)
>>> Map("alice" -> 10).put("bob", 1)
Map("alice" -> 10, "bob" -> 1)
>>> Map("a" -> 1).keys()
Set("a")
```

| 操作 | 意味 | キーがないとき |
| :--- | :--- | :--- |
| `m.get(k)` | 値を取り出す | **実行時エラー** |
| `m.set(k, v)` | 既存のキーの値を差し替える | **実行時エラー** |
| `m.setBy(k, f)` | 既存のキーの値に関数 `f` を適用する | **実行時エラー** |
| `m.put(k, v)` | キーを追加する（あれば差し替える） | 追加される |
| `S.mapBy(f)` | 集合 `S` の各要素をキーにし、`f` で値を作る | — |

キーがないときに `get` すると、次のように実行時エラーになります。

```text
>>> Map("alice" -> 10).get("bob")
runtime error:
 Error [QNT507]: Called 'get' with a non-existing key. Key is "bob". Map has keys: "alice"
```

TypeScript の `Map.get` は `undefined` を返しますが、Quint は**存在しないキーを使ったことをバグとして止めます**。そのため、銀行のモデルでは「最初にすべての口座を `mapBy` で作っておき、その後は `setBy` で値だけを変える」という形にします。

## 2.5 リストと `foldl`

順序が意味を持つ並び（取引の履歴など）にはリストを使います。

```quint repl
>>> List(3, 1, 2)
[3, 1, 2]
>>> List(1, 2, 3)[0]
1
>>> List(1, 2).append(3)
[1, 2, 3]
>>> List(1, 2, 3).select(x => x > 1)
[2, 3]
>>> List(10, 20).foldl(0, (acc, x) => acc + x)
30
```

`foldl` は**左から順に**畳み込みます。TypeScript の `xs.reduce((acc, x) => ..., init)` と同じですが、初期値が先に来ます。取引の履歴を順番に適用するような、**順序が結果を変える計算**は `foldl` で書きます。

## 2.6 銀行のドメインモデル `bank_model`

ここまでの道具で、銀行のドメインモデルを書きましょう。このモジュールが、第4章以降のすべての章の前提定義になります。

```quint play prelude-source="bank_model"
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
```

設計のポイントは、**「実行してよいか」（`canApply`）と「実行したらどうなるか」（`applyTx`）を分けた**ことです。`applyTx` は残高を確認せずに計算だけをします。確認を `canApply` に分けておくと、第5章で「確認を忘れた ATM」のようなバグを仕込んだり、第7章で「確認と実行の間に他の処理が割り込む」競合状態を表したりできます。

REPL に読み込んで、取引の履歴を順番に適用してみましょう。

```quint repl:bank_model
>>> val b0 = openAll(ACCOUNTS)

>>> val txs = List(Deposit({ account: "alice", amount: 100 }), Transfer({ src: "alice", dst: "bob", amount: 30 }))

>>> txs.foldl(b0, applyTx)
Map("alice" -> 70, "bob" -> 30, "carol" -> 0)
>>> total(txs.foldl(b0, applyTx))
100
>>> txs.foldl(0, (sum, tx) => sum + delta(tx))
100
>>> canApply(b0, Withdraw({ account: "bob", amount: 1 }))
false
```

最後の 2 行が大事です。「**全口座の残高の合計は、それまでの取引の `delta` の合計に等しい**」という性質は、第5章以降で状態機械の不変条件として検査します。

## 2.7 Quint では再帰が書けない

関数型言語に慣れた方は、リストの合計を再帰で書きたくなるかもしれません。しかし Quint では、**関数が自分自身を呼ぶ定義は書けません**。

```quint play typecheck="fail"
module noRecursion {
  pure def fact(n: int): int = if (n <= 1) 1 else n * fact(n - 1)
}
```

```text
$ quint typecheck noRecursion.qnt
Error [QNT099]: Found cyclic declarations. Use fold and foldl instead of recursion
```

エラーメッセージのとおり、繰り返しは `fold` / `foldl` で書きます。`fact` なら `1.to(n).fold(1, (acc, i) => acc * i)` です。

::: info なぜ Quint は再帰を許さないのか？
プログラミング言語としては不便に見える制約です。しかしこれは、**Quint の仕様を機械が網羅的に調べられるようにするため**の制約です。

再帰がなければ、すべての計算は「有限の集合やリストを畳み込む」形になり、必ず終わります。そのおかげで、第6章のモデル検査器は仕様を論理式に翻訳したり、すべての状態を数え上げたりできます。Lean が再帰関数に停止性を要求するのと同じく、**「何でも書ける」ことより「機械が確実に扱える」ことを優先した**設計です。その恩恵は第6章ではっきり分かります。
:::

---

<script setup>
const ex2_1 = {
  title: '演習 2.1：残高が少ない口座',
  prompt: '残高が threshold 未満の口座の集合を返す lowAccounts と、すべての口座の残高が threshold 以上かどうかを返す allAtLeast を実装してください。',
  prelude: 'bank_model',
  cmd: 'test',
  starterCode: `module ex2_1 {
  import bank_model.*

  /// 残高が threshold 未満の口座
  pure def lowAccounts(b: Balances, threshold: int): Set[Account] =
    Set() // TODO

  /// すべての口座の残高が threshold 以上か
  pure def allAtLeast(b: Balances, threshold: int): bool =
    false // TODO

  pure val sample: Balances = Map("alice" -> 70, "bob" -> 30, "carol" -> 0)

  run lowAccountsTest = all {
    assert(lowAccounts(sample, 50) == Set("bob", "carol")),
    assert(lowAccounts(sample, 0) == Set()),
  }

  run allAtLeastTest = all {
    assert(allAtLeast(sample, 0)),
    assert(not(allAtLeast(sample, 1))),
  }
}`,
  hint: 'マップのキーの集合は b.keys() で取れます。lowAccounts は filter、allAtLeast は forall を使います。',
  solutionCode: `module ex2_1_solution {
  import bank_model.*

  /// 残高が threshold 未満の口座
  pure def lowAccounts(b: Balances, threshold: int): Set[Account] =
    b.keys().filter(a => b.get(a) < threshold)

  /// すべての口座の残高が threshold 以上か
  pure def allAtLeast(b: Balances, threshold: int): bool =
    b.keys().forall(a => b.get(a) >= threshold)

  pure val sample: Balances = Map("alice" -> 70, "bob" -> 30, "carol" -> 0)

  run lowAccountsTest = all {
    assert(lowAccounts(sample, 50) == Set("bob", "carol")),
    assert(lowAccounts(sample, 0) == Set()),
  }

  run allAtLeastTest = all {
    assert(allAtLeast(sample, 0)),
    assert(not(allAtLeast(sample, 1))),
  }
}`,
  solutionNote: 'allAtLeast(b, 0) は、第5章で書く不変条件「残高は 0 以上」そのものです。不変条件は、このような状態についての真偽値の式として書きます。',
}

const ex2_2 = {
  title: '演習 2.2：実行できない取引を飛ばして履歴を適用する',
  prompt: '取引の履歴 txs を先頭から順に適用します。ただし canApply が false の取引は適用せずに飛ばします。最終的な残高を返す replay を実装してください。',
  prelude: 'bank_model',
  cmd: 'test',
  starterCode: `module ex2_2 {
  import bank_model.*

  /// 実行できない取引は飛ばして、履歴を順に適用する
  pure def replay(b: Balances, txs: List[Tx]): Balances =
    b // TODO

  pure val txs: List[Tx] = List(
    Deposit({ account: "alice", amount: 50 }),
    Withdraw({ account: "bob", amount: 10 }),
    Transfer({ src: "alice", dst: "bob", amount: 20 }),
    Transfer({ src: "alice", dst: "alice", amount: 5 }),
  )

  run replayTest = all {
    assert(replay(openAll(ACCOUNTS), txs) == Map("alice" -> 30, "bob" -> 20, "carol" -> 0)),
    assert(total(replay(openAll(ACCOUNTS), txs)) == 50),
  }
}`,
  hint: 'txs.foldl(b, (acc, tx) => ...) の中で、if (canApply(acc, tx)) applyTx(acc, tx) else acc と分岐します。',
  solutionCode: `module ex2_2_solution {
  import bank_model.*

  /// 実行できない取引は飛ばして、履歴を順に適用する
  pure def replay(b: Balances, txs: List[Tx]): Balances =
    txs.foldl(b, (acc, tx) => if (canApply(acc, tx)) applyTx(acc, tx) else acc)

  pure val txs: List[Tx] = List(
    Deposit({ account: "alice", amount: 50 }),
    Withdraw({ account: "bob", amount: 10 }),
    Transfer({ src: "alice", dst: "bob", amount: 20 }),
    Transfer({ src: "alice", dst: "alice", amount: 5 }),
  )

  run replayTest = all {
    assert(replay(openAll(ACCOUNTS), txs) == Map("alice" -> 30, "bob" -> 20, "carol" -> 0)),
    assert(total(replay(openAll(ACCOUNTS), txs)) == 50),
  }
}`,
  solutionNote: 'bob は残高 0 なので引き出しは飛ばされ、alice から alice への送金も src != dst の確認で飛ばされます。このように「取引の列を、実行できるものだけ順に適用する」のは、第4章の状態機械が 1 ステップずつ行うことを、まとめて計算したものです。',
}
</script>

## 章末ハンズオン演習

<ExerciseBox v-bind="ex2_1" />

<ExerciseBox v-bind="ex2_2" />

---

## まとめ

- レコード・タプル・合併型でドメインのデータを表し、`match` はすべての種類を書かないと型エラーになる。
- 集合（順序・重複なし）、マップ（キーがないと `get` / `set` はエラー）、リスト（順序あり）を使い分ける。
- 繰り返しは再帰ではなく `fold` / `foldl` で書く。これは機械が仕様を確実に扱えるようにするための制約である。
- 銀行のドメインモデル `bank_model` を作った。「実行してよいか」（`canApply`）と「実行したらどうなるか」（`applyTx`）を分けてある。

ここまでで、Quint で値と関数を書く土台ができました。次の [第3章：振る舞いを形式化するとは何か](/chapters/03-formalization) では、いったんコードから離れ、「システムの振る舞いを仕様として書き、機械に検査させる」とはどういうことかの全体像を掴みます。
