# 第1章：Quint の基本と型システム

この章では、Quint をまず「**強い型を持つ、副作用のない小さな関数型言語**」として触ります。状態機械やモデル検査は第4章以降の話です。ここでは REPL で式を評価し、値と関数を定義し、型推論と型エラーに慣れることを目標にします。

## 1.1 Quint とは何をする言語か

Quint は、**システムの設計（仕様）を書いて、機械に検査させるための言語**です。TLA+ という形式仕様記述言語の理論（Temporal Logic of Actions）を土台にしつつ、TypeScript や Scala に近い見た目の構文と、型検査・REPL・テストといった開発ツールを備えています。

| | 実装のコード（TypeScript / Java） | Quint の仕様 |
| :--- | :--- | :--- |
| 書くもの | 「どう動くか」の手順 | 「何が起こりうるか」と「何が起きてはいけないか」 |
| 実行すると | 1 通りの動きをする | 起こりうる動きを**たくさん（ときには全部）**調べる |
| 見つかるもの | テストで書いたケースの失敗 | 不変条件を破る**反例の動き（トレース）** |

建築にたとえると、実装は「建物そのもの」、Quint の仕様は「構造計算をした設計図」です。建ててから壊れることに気づくより、設計図の段階で「この荷重のかかり方だと梁が折れる」と分かるほうが安く済みます。Quint はその「構造計算」を、並行処理や分散システムの設計に対して行う道具です。

::: info この教材の進め方
本文のコードブロックには「⬇ ファイル名.qnt」のボタンと、実行するコマンドが付いています。ファイルを保存してコマンドを打てば、本文と同じ結果になります。インストール方法は [はじめに](/setup) を見てください。
:::

## 1.2 REPL で式を評価する

ターミナルで `quint` とだけ打つと REPL（対話環境）が起動します。`>>>` の後ろに式を入力すると、その値が表示されます。

```quint repl
>>> 1 + 2 * 3
7
>>> 10 / 3
3
>>> 10 % 3
1
>>> -10 / 3
-3
>>> 2^62 * 4
18446744073709551616
```

- Quint の整数型 `int` は**上限のない整数**です。TypeScript の `number` のような浮動小数点数や、Java の `int` のような 32 ビットの桁あふれはありません。
- 割り算 `/` は整数の割り算で、0 の方向に切り捨てます（`-10 / 3` は `-3`）。小数はありません。
- 累乗は `^` です。

文字列と真偽値も使えます。

```quint repl
>>> "abc" == "abc"
true
>>> 7 > 3 and 2 > 5
false
>>> not(true)
false
>>> false implies true
true
```

論理演算は記号ではなく `and` / `or` / `not` / `implies`（ならば）という単語で書きます。`implies` は「`A implies B` は、A が偽なら常に真」という論理学の「ならば」で、第5章以降で不変条件を書くときによく使います。

::: tip `==` だけで、`===` はない
TypeScript の `==` と `===` のような区別はありません。Quint の `==` は常に「値として等しいか」を比べます。後で出てくる集合やマップ、レコードも、中身が同じなら `==` で `true` になります（参照の比較という考え方がありません）。
:::

## 1.3 モジュールと `pure val` / `pure def`

REPL で試すだけでなく、ファイルに定義を書いてみましょう。Quint のコードは必ず `module` の中に書きます。

```quint play cmd="test"
module basics {
  /// 手数料率（%）
  pure val FEE_PERCENT: int = 1

  /// 引き出し額に対する手数料（端数は切り上げ）
  pure def fee(amount: int): int = (amount * FEE_PERCENT + 99) / 100

  /// 手数料込みで引き落とされる額
  pure def withFee(amount: int): int = amount + fee(amount)

  run feeTest = all {
    assert(fee(1) == 1),
    assert(fee(100) == 1),
    assert(fee(101) == 2),
    assert(withFee(250) == 253),
  }
}
```

- `pure val 名前 = 式` は定数、`pure def 名前(引数) = 式` は関数の定義です。TypeScript でいえば `const` と、`return` 文だけの関数にあたります。
- `pure` は「**状態（第4章で出てくる変数）を読まない**」という印です。`pure` なものは同じ引数に対して必ず同じ値を返します。
- `///` で始まるコメントはドキュメントコメントです。
- `run feeTest = all { assert(...), ... }` は**テスト**です。`quint test basics.qnt` で実行すると、`assert` がすべて成り立つかを確かめます。`quint test` が実行するのは、**名前が `Test` で終わる `run`** です（`run` の仕組みは第9章で詳しく扱います。今は「テストを書く場所」と思ってください）。

ファイルを保存して、コマンドを実行してみましょう。

```text
$ quint test basics.qnt

  basics
    ok feeTest passed 1 test(s)

  1 passing (20ms)
```

ファイルに書いた定義は、REPL に読み込んで試すこともできます。`quint -r basics.qnt::basics` と打つと、モジュール `basics` の定義が使える状態で REPL が起動します。

## 1.4 関数とラムダ、ドット記法

関数は値としても扱えます。名前を付けずに書く関数（ラムダ）は `x => 式` と書きます。TypeScript のアロー関数と同じ形です。

```quint repl
>>> pure def double(x: int): int = 2 * x

>>> double(21)
42
>>> 21.double()
42
>>> if (3 > 2) "yes" else "no"
"yes"
```

- `21.double()` は `double(21)` と同じ意味です。Quint では**どの関数でも、第1引数をドットの前に出して呼べます**（UFCS：統一関数呼び出し構文）。`balances.get("alice")` のような書き方は、`get(balances, "alice")` を読みやすく書いたものです。
- `if` は文ではなく**式**で、`else` を省略できません。TypeScript の三項演算子 `c ? a : b` に近いものです。
- 定義を入力した行は値を返さないので、REPL には何も表示されません。

::: tip `let` の代わりに、ブロックの中の `val`
関数の中で途中の計算に名前を付けたいときは、`{ }` のブロックの中に `pure val` を並べ、最後に結果の式を書きます。

```quint play
module blocks {
  pure def withFee(amount: int): int = {
    pure val fee = (amount + 99) / 100
    amount + fee
  }
}
```

ブロック全体が 1 つの式で、最後の式がその値になります。`return` はありません。
:::

## 1.5 型と型推論

Quint は静的に型検査されます。引数と戻り値の型は書くことも省略することもでき、省略すると型推論が補います。

```quint play
module types {
  // 型を書いた定義
  pure def add(x: int, y: int): int = x + y

  // 型を省略した定義：x + y から int と推論される
  pure def add2(x, y) = x + y

  // 型変数（小文字 1 文字など）を使った多相的な関数
  pure def first(pair: (a, b)): a = pair._1

  pure val p: (int, str) = (1, "one")
  pure val one: int = first(p)
}
```

- `(a, b)` はタプル型で、`pair._1` は 1 番目の要素です。
- `a` や `b` のような**小文字で始まる型名は型変数**です。TypeScript の `function first<A, B>(pair: [A, B]): A` と同じ意味になります。

型が合わないと、`quint typecheck` がエラーを出します。

```quint play typecheck="fail"
module typeError {
  pure def addFee(amount: int): int = amount + "100"
}
```

```text
$ quint typecheck typeError.qnt
Error [QNT000]: Couldn't unify int and str
```

`int` と `str` を `+` しようとしたので、「`int` と `str` を同じ型にできない（unify できない）」と言われています。TypeScript の `1 + "100"` が文字列の連結として通ってしまうのとは違い、Quint では暗黙の型変換は一切ありません。

::: info なぜ仕様に型が必要なのか
「仕様はしょせん設計メモなので、型はなくてもよいのでは」と思うかもしれません。しかし Quint の仕様は、第5章以降で何百万通りもの動きを機械に調べさせる対象です。型の取り違えのような単純な間違いで検査が空振りしたり、意味のない反例が出たりするのを、**検査を走らせる前に**防ぐのが型検査の役割です。
:::

## 1.6 `pure` が付く意味

ここまでの定義にはすべて `pure` を付けてきました。Quint には、定義が「何を読み、何を書くか」によって 4 つの種類があります。

| 種類 | 読めるもの | 書けるもの | 例 |
| :--- | :--- | :--- | :--- |
| `pure val` / `pure def` | 引数と定数だけ | なし | 手数料の計算 |
| `val` / `def` | 状態変数も読める | なし | 「全口座の残高が 0 以上」（不変条件） |
| `action` | 状態変数 | 状態変数の**次の値** | 「引き出す」という操作 |
| `temporal` | 状態の列全体 | なし | 「いつか必ず処理される」 |

Quint はこの区別を**エフェクトシステム**で検査します。たとえば `pure def` の中で状態変数を読むと、型エラーと同じようにエラーになります。この区別のおかげで、第2章で書く純粋な関数は「いつ呼んでも同じ結果」であることが保証され、第4章以降の状態機械から安心して使えます。

---

<script setup>
const ex1_1 = {
  title: '演習 1.1：手数料の上限と下限',
  prompt: '引き出し手数料を「1%（端数切り上げ）。ただし最低 100、最高 1000」にします。clamp（値を下限と上限の間に収める関数）を実装し、それを使って fee を完成させてください。',
  cmd: 'test',
  starterCode: `module ex1_1 {
  /// x を lo 以上 hi 以下に収める
  pure def clamp(x: int, lo: int, hi: int): int =
    x // TODO

  /// 手数料：1%（端数切り上げ）。ただし最低 100、最高 1000
  pure def fee(amount: int): int =
    clamp((amount + 99) / 100, 100, 1000)

  run clampTest = all {
    assert(clamp(5, 0, 10) == 5),
    assert(clamp(-3, 0, 10) == 0),
    assert(clamp(42, 0, 10) == 10),
  }

  run feeTest = all {
    assert(fee(500) == 100),
    assert(fee(50000) == 500),
    assert(fee(1000000) == 1000),
  }
}`,
  hint: 'if は式なので、if (x < lo) lo else if (x > hi) hi else x のように入れ子にできます。',
  solutionCode: `module ex1_1_solution {
  /// x を lo 以上 hi 以下に収める
  pure def clamp(x: int, lo: int, hi: int): int =
    if (x < lo) lo else if (x > hi) hi else x

  /// 手数料：1%（端数切り上げ）。ただし最低 100、最高 1000
  pure def fee(amount: int): int =
    clamp((amount + 99) / 100, 100, 1000)

  run clampTest = all {
    assert(clamp(5, 0, 10) == 5),
    assert(clamp(-3, 0, 10) == 0),
    assert(clamp(42, 0, 10) == 10),
  }

  run feeTest = all {
    assert(fee(500) == 100),
    assert(fee(50000) == 500),
    assert(fee(1000000) == 1000),
  }
}`,
  solutionNote: 'if ... else if ... else ... は TypeScript の三項演算子の入れ子と同じ形です。Quint の if は必ず else を持つので、値が決まらない分岐を書き忘れることがありません。',
}

const ex1_2 = {
  title: '演習 1.2：関数を受け取る関数',
  prompt: '関数 f を 2 回適用する twice を実装してください。twice(x => x + 3, 10) は 16 になります。また、twice と fee を組み合わせて「手数料の手数料」を計算する feeOfFee を定義してください。',
  cmd: 'test',
  starterCode: `module ex1_2 {
  pure def fee(amount: int): int = (amount + 99) / 100

  /// f を 2 回適用する
  pure def twice(f: int => int, x: int): int =
    x // TODO

  /// 手数料に、さらに手数料をかけた額（fee(fee(amount))）
  pure def feeOfFee(amount: int): int =
    0 // TODO: twice を使って書く

  run twiceTest = all {
    assert(twice(x => x + 3, 10) == 16),
    assert(twice(x => x * x, 3) == 81),
    assert(feeOfFee(1000000) == 100),
  }
}`,
  hint: '関数の型は int => int と書きます。twice の本体は f(f(x))、feeOfFee の本体は twice(fee, amount) です。',
  solutionCode: `module ex1_2_solution {
  pure def fee(amount: int): int = (amount + 99) / 100

  /// f を 2 回適用する
  pure def twice(f: int => int, x: int): int =
    f(f(x))

  /// 手数料に、さらに手数料をかけた額（fee(fee(amount))）
  pure def feeOfFee(amount: int): int =
    twice(fee, amount)

  run twiceTest = all {
    assert(twice(x => x + 3, 10) == 16),
    assert(twice(x => x * x, 3) == 81),
    assert(feeOfFee(1000000) == 100),
  }
}`,
  solutionNote: '名前の付いた関数 fee も、ラムダ x => x + 3 も、同じように引数として渡せます。第2章では、この「関数を受け取る関数」を使ってコレクションを操作します。',
}
</script>

## 章末ハンズオン演習

<ExerciseBox v-bind="ex1_1" />

<ExerciseBox v-bind="ex1_2" />

---

## まとめ

- Quint は、システムの設計を仕様として書き、機械に検査させるための言語である。
- `int` は上限のない整数、論理演算は `and` / `or` / `not` / `implies`、`if` は `else` が必須の式。
- `pure val` / `pure def` は状態を読まない定数と関数。どの関数も `x.f(y)` の形で呼べる。
- 型は推論されるが、合わない型は `quint typecheck` が検査の前に見つける。
- 定義には `pure` / 状態を読む / `action` / `temporal` の 4 種類があり、エフェクトシステムがその区別を守らせる。

次の [第2章：データ型とコレクションで銀行をモデル化する](/chapters/02-datatypes) では、レコード・合併型・集合・マップを使って、この教材を通して使い続ける「銀行」のドメインモデルを作ります。
