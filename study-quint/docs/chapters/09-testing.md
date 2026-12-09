# 第9章：テストとトレースで実装とつなぐ

第8章までで、銀行の**仕様**が正しいことを、シミュレーション・モデル検査・時相性質の検査で確かめてきました。しかし、銀行で実際に動くのは仕様ではなく、TypeScript や Java で書かれた**実装**です。どれほど仕様を検査しても、実装が仕様どおりでなければ意味がありません。

この章では、仕様と実装をつなぐ 2 つの道具を学びます。

1. `run` で書く**テスト**：仕様そのものが、思ったとおりに振る舞うかを確かめる。
2. **モデルベーステスト**：仕様から作った実行の記録（トレース）を実装に流し込み、実装が仕様と同じように振る舞うかを確かめる。

::: tip たとえ：設計図と建物
仕様を検査することは、**設計図**を構造計算で確かめることに当たります。設計図が正しくても、施工がずれていれば建物は傾きます。モデルベーステストは、**設計図の上で考えられるさまざまな使い方を、実際の建物で試してみる**検査です。設計図が「この扉は内側にしか開かない」と言っているのに、建物の扉が外にも開いたら、どちらかが間違っています。
:::

## 9.1 実装とつなぐための仕様

モデルベーステストでは、仕様の状態と実装の状態を突き合わせます。そのため、**実装から観察できることを、仕様の状態として持っておく**と都合がよくなります。

第4章の `bank_v1` では、業務ルールに合わない取引は「実行できないアクション」でした。しかし、実装の銀行は、ルールに合わない依頼が来ても止まりません。**例外を投げて断る**だけです。そこで、窓口に依頼が届くたびに、結果（実行したか、断ったか）を `lastResult` に記録する仕様にします。

```quint play:bank_model cmd="run --invariant=noNegative" same-as="mbt/bank_mbt.qnt"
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
```

`bank_v1` との違いは 2 つです。

- `request` は**いつでも実行できる**アクションです。ルールに合わない依頼は、状態を変えずに `lastResult` を `"rejected"` にします。
- `step` は、取引の値（`Tx`）ではなく、**窓口に届く依頼の中身**（種類・口座 2 つ・金額）を `nondet` で選びます。実装の API（`deposit(account, amount)` など）にそのまま渡せる形にしておくためです。

`step` が選ぶ `b` は、送金のときだけ使われ、入金・出金のときは無視されます。実装の API に合わせた結果です。

::: info 仕様の形は、使い道で決まる
「ルールに合わない取引は起こらない」（`bank_v1`）と「ルールに合わない依頼は断られる」（`bank_mbt`）は、どちらも正しい銀行の仕様です。不変条件を検査するだけなら前者のほうが簡潔です。実装と突き合わせるなら、断ったという事実も観察できる後者が向いています。第2章で見たように、ドメインモデルは目的に合わせて作ります。
:::

## 9.2 `run` でテストを書く

第1章から何度か使ってきた `run` を、ここでまとめて整理します。`run` は**アクションをつないだ筋書き**に名前を付けたもので、`quint test` は名前が `Test` で終わる `run` を実行します。

```quint play:bank_model with="bank_mbt" cmd="test"
module bank_mbt_test {
  import bank_model.*
  import bank_mbt.*

  run depositThenWithdrawTest =
    init
      .then(request("deposit", "alice", "alice", 50))
      .then(request("withdraw", "alice", "alice", 20))
      .expect(balances.get("alice") == 30 and lastResult == "ok")

  run overdraftIsRejectedTest =
    init
      .then(request("withdraw", "bob", "bob", 10))
      .expect(lastResult == "rejected" and balances == openAll(ACCOUNTS))

  run selfTransferIsRejectedTest =
    init
      .then(request("deposit", "alice", "alice", 50))
      .then(request("transfer", "alice", "alice", 30))
      .expect(lastResult == "rejected" and balances.get("alice") == 50)

  run repeatedDepositTest =
    init
      .then(3.reps(_ => request("deposit", "carol", "carol", 10)))
      .expect(balances.get("carol") == 30)
}
```

```text
$ quint test bank_mbt_test.qnt

  bank_mbt_test
    ok depositThenWithdrawTest passed 1 test(s)
    ok overdraftIsRejectedTest passed 1 test(s)
    ok selfTransferIsRejectedTest passed 1 test(s)
    ok repeatedDepositTest passed 1 test(s)

  4 passing (33ms)
```

| 書き方 | 意味 | TypeScript のテストでいえば |
| --- | --- | --- |
| `A.then(B)` | A を実行してから B を実行する。どちらかが実行できなければ、テストは失敗 | 手順を順に呼ぶ |
| `A.expect(P)` | A の後の状態で P が成り立つことを確かめる | `expect(...).toBe(...)` |
| `A.fail()` | A が**実行できない**ことを確かめる | `expect(() => ...).toThrow()` |
| `n.reps(i => A)` | A を n 回繰り返す（`i` は 0 から数えた回数） | `for` ループ |
| `assert(P)` | 状態を使わずに、式 P が成り立つことを確かめる | `assert(...)` |

`bank_mbt` の `request` はいつでも実行できるので、このモジュールのテストでは `.fail()` を使いません。第4章の `bank_v1` のように、ルールに合わない取引を実行できないアクションとして書いた仕様では、`.fail()` で「この取引は起こらない」ことを確かめます。

`quint test` の主なオプションは次のとおりです。

- `--match=<正規表現>`：名前が一致する `run` だけを実行します。たとえば `--match=Rejected` なら、名前に `Rejected` を含む 2 つだけが実行されます。`--match` を付けると、名前が `Test` で終わらない `run` も選べます。
- `--verbosity=3`：失敗したテストについて、各ステップで何が実行されたかを表示します（後述）。

## 9.3 ランダムなテスト

`run` の中で `nondet` を使うと、**ランダムに値を選ぶテスト**になります。`quint test` は、こうしたテストを既定で 10,000 回実行します。TypeScript でいえば fast-check のような**性質ベーステスト**（property-based testing）です。

「残高のある口座からの送金は、必ず成功する」という性質をテストしてみます。

```quint play:bank_model with="bank_mbt" cmd="test" expect="fail"
module bank_mbt_pbt {
  import bank_model.*
  import bank_mbt.*

  run transferSucceedsTest = {
    nondet a = ACCOUNTS.oneOf()
    nondet b = ACCOUNTS.oneOf()
    init
      .then(request("deposit", a, a, 100))
      .then(request("transfer", a, b, 30))
      .expect(lastResult == "ok")
  }
}
```

```text
$ quint test bank_mbt_pbt.qnt

  bank_mbt_pbt
    1) transferSucceedsTest failed after 5 test(s)

  1 failed

  1) transferSucceedsTest:
       Error [QNT508]: Expect condition does not hold true
        ...
    Use --seed=0xaa42ac704ac44ab4 --match=transferSucceedsTest to repeat.
```

5 回目で失敗しました（何回目で失敗するかは、実行のたびに変わります）。表示された `--seed` を付けて実行し直すと、同じ失敗を再現できます。何が選ばれたかを見るには、`--verbosity=3` を付けます。ステップごとの関数の呼び出しを詳しく見たいときは、`--backend=typescript` も付けます（TypeScript 版の評価器は、呼び出しの木を表示してくれます）。

```text
$ quint test bank_mbt_pbt.qnt --seed=0x1 --verbosity=3 --backend=typescript
...
[Frame 2]
request("transfer", "alice", "alice", 30) => true
└─ canApply(
     Map("alice" -> 100, "bob" -> 0, "carol" -> 0),
     Transfer({ amount: 30, dst: "alice", src: "alice" })
   ) => false
...
```

`a` と `b` に同じ `"alice"` が選ばれ、自分への送金は断られていました。間違っていたのは仕様ではなく、**テストが言っている性質のほう**です。正しい性質は「残高があり、**送金先が別の口座なら**、必ず成功する」です。このように、ランダムなテストは、自分が思い込んでいた性質の穴を教えてくれます（演習 9.1 で、この種の性質を正しく書き直します）。

::: tip テスト・シミュレーション・モデル検査の違い
`nondet` を使ったテストは、`quint run` と同じく、ランダムに選んだ実行を試すだけです。違いは、**どこから始めて、どの手順を踏むか**をテストが決めていることです。「入金した直後の送金」のように、調べたい場面に絞ってランダムに試したいときに向いています。すべての実行を調べたいなら、第6章のモデル検査を使います。
:::

## 9.4 トレースを書き出す（ITF）

ここからは、仕様と**実装**をつなぎます。最初の一歩は、`quint run` の実行の記録を、ほかのプログラムが読める形で書き出すことです。

```text
$ quint run bank_mbt.qnt --mbt --max-steps=10 --n-traces=3 --out-itf=trace.itf.json
```

- `--mbt` を付けると、各状態に「どのアクションが実行されたか」（`mbt::actionTaken`）と「`nondet` で何が選ばれたか」（`mbt::nondetPicks`）が加わります。
- `--out-itf=trace.itf.json` で、トレースを **ITF**（Informal Trace Format）という JSON 形式で書き出します。`--n-traces=3` を付けると、`trace0.itf.json`、`trace1.itf.json`、`trace2.itf.json` の 3 つのファイルができます。

ITF の 1 つの状態は、次のような JSON です（読みやすく整形しています）。

```json
{
  "#meta": { "index": 1 },
  "balances": {
    "#map": [
      ["alice", { "#bigint": "0" }],
      ["bob", { "#bigint": "0" }],
      ["carol", { "#bigint": "54" }]
    ]
  },
  "lastResult": "ok",
  "mbt::actionTaken": "step",
  "mbt::nondetPicks": {
    "a": { "tag": "Some", "value": "carol" },
    "b": { "tag": "Some", "value": "alice" },
    "kind": { "tag": "Some", "value": "deposit" },
    "n": { "tag": "Some", "value": { "#bigint": "54" } }
  }
}
```

JSON にない Quint の値は、`#` で始まるキーで表されます。

| Quint の値 | ITF での表し方 |
| --- | --- |
| 整数 `54` | `{ "#bigint": "54" }`（桁あふれしないよう文字列） |
| マップ | `{ "#map": [[キー, 値], ...] }` |
| 集合 | `{ "#set": [...] }` |
| タプル | `{ "#tup": [...] }` |
| 列挙型の値 `Some(x)` | `{ "tag": "Some", "value": x }` |
| 文字列・真偽値・レコード | JSON の文字列・真偽値・オブジェクト |

`nondetPicks` の各値は `Some(選ばれた値)` か `None` です。`init` の状態では何も選ばれていないので、すべて `None` になります。

## 9.5 トレースを実装に再生する（モデルベーステスト）

教材のリポジトリの `mbt/` ディレクトリに、次の 3 つのファイルがあります。

| ファイル | 中身 |
| --- | --- |
| `mbt/bank_mbt.qnt` | 9.1 節の仕様（前提定義を含む） |
| `mbt/bank.ts` | TypeScript で書いた銀行の**実装**。バグが 1 つ入っている |
| `mbt/replay.ts` | 仕様のトレースを実装に再生して、突き合わせるスクリプト |

実装は、どこにでもありそうな銀行のクラスです。

```ts
// mbt/bank.ts（抜粋）
export class Bank {
  readonly balances = new Map<Account, number>()

  withdraw(account: Account, amount: number): void {
    if (amount <= 0) throw new InvalidRequest('amount must be positive')
    if (this.balanceOf(account) < amount) throw new InsufficientFunds(account)
    this.balances.set(account, this.balanceOf(account) - amount)
  }

  transfer(src: Account, dst: Account, amount: number): void {
    if (amount <= 0) throw new InvalidRequest('amount must be positive')
    const srcBalance = this.balanceOf(src)
    const dstBalance = this.balanceOf(dst)
    if (srcBalance < amount) throw new InsufficientFunds(src)
    this.balances.set(src, srcBalance - amount)
    this.balances.set(dst, dstBalance + amount)
  }
  // ...
}
```

`replay.ts` がしていることは、次の 3 つだけです。

1. `quint run bank_mbt.qnt --mbt --out-itf=...` で、トレースを 200 本書き出す。
2. トレースごとに新しい `Bank` を作り、各状態の `mbt::nondetPicks` から依頼を取り出して、実装のメソッドを呼ぶ。例外が出たら「断った」とみなす。
3. 実装の結果（`ok` か `rejected` か）と残高が、仕様の次の状態の `lastResult` と `balances` に一致するかを確かめる。

中心部分は次のとおりです。

```ts
// mbt/replay.ts（抜粋）
for (let i = 1; i < states.length; i++) {
  const s = states[i]
  const picks = s['mbt::nondetPicks']
  const kind: string = pick(picks, 'kind')
  const a: string = pick(picks, 'a')
  const b: string = pick(picks, 'b')
  const n: number = pick(picks, 'n')

  let result = 'ok'
  try {
    if (kind === 'deposit') bank.deposit(a, n)
    else if (kind === 'withdraw') bank.withdraw(a, n)
    else bank.transfer(a, b, n)
  } catch {
    result = 'rejected'
  }

  if (result !== s.lastResult || !sameBalances(s.balances, bank.balances)) {
    // 食い違いを報告して終了する
  }
}
```

実行してみます（`npm install` 済みの教材リポジトリで `npm run mbt` としても同じです）。

```text
$ node mbt/replay.ts
✖ 仕様と実装が食い違いました（trace0.itf.json のステップ 7）
  依頼:       transfer(bob -> bob, 17)
  仕様の結果: rejected  残高 { alice: 0, bob: 56, carol: 0 }
  実装の結果: ok  残高 { alice: 0, bob: 73, carol: 0 }
```

トレースはランダムに作られるので、食い違いが見つかる場所は実行のたびに変わります。それでも、200 本 × 10 ステップのどこかで、ほぼ確実に見つかります。

**自分への送金**です。仕様は断りますが、実装は受け付けたうえに、bob の残高を 56 から 73 に**増やして**います。お金が 17 円湧いて出ました。

原因は `transfer` の書き方にあります。

1. `srcBalance` と `dstBalance` を先に読む。自分への送金では、どちらも 56。
2. `src` に `56 - 17 = 39` を書く。
3. `dst` に `56 + 17 = 73` を書く。**2. で書いた値を上書きする**。

第7章の ATM の競合と同じ「古い値を読んで書く」形のバグが、並行性のない 1 つのメソッドの中で起きています。実装には `src !== dst` の確認もありません。どちらか 1 つがあれば、このバグは表に出ませんでした。

直した実装 `mbt/bank_fixed.ts` では、自分への送金を例外で断り、残高をそのつど読み直します。

```text
$ node mbt/replay.ts mbt/bank_fixed.ts
✔ 200 本のトレース（2000 ステップ）で、仕様と実装が一致しました
```

::: tip 見つかったバグは、テストとして残す
モデルベーステストで見つけたバグは、ランダムに見つかったものです。次も同じ実行が選ばれるとは限りません。見つけたら、9.2 節の `selfTransferIsRejectedTest` のような決まった筋書きのテストを、仕様の側と実装の側（TypeScript の単体テスト）の両方に残しておきます。
:::

## 9.6 モデルベーステストの考えどころ

モデルベーステストは強力ですが、何を確かめているかを意識しておく必要があります。

- **仕様が選ばない値は、試されない**。`step` は金額を 1 から 100 の間で選ぶので、実装の `amount <= 0` の確認は一度も試されません。0 や負の金額も試したいなら、仕様の `nondet n = ...` の範囲を広げます（業務ルールが断ってくれるので、仕様の不変条件は壊れません）。
- **突き合わせる対象を決める**。ここでは残高と結果の 2 つだけを比べました。実装が断った**理由**（残高不足か、不正な依頼か）まで確かめたいなら、仕様の `lastResult` を `"insufficient"` と `"invalid"` に分けます。仕様の状態は、実装の観察できる状態を**抽象化**したものです。
- **再生する側が、仕様と実装の言葉を翻訳する**。`replay.ts` は「`kind` が `"transfer"` なら `bank.transfer(a, b, n)` を呼ぶ」という対応を知っています。この翻訳が間違っていると、正しい実装も間違って見えます。翻訳は、できるだけ単純に保ちます。

::: info ほかの言語の実装でも同じ
ITF はただの JSON なので、実装が Java でも Rust でも、同じやり方で再生できます。Rust 向けには、ITF を読み込むライブラリ（`itf` クレート）も公開されています。
:::

<script setup>
const ex9_1 = {
  title: '演習 9.1：性質を正しく書く',
  prompt: '次のランダムなテストは「alice・bob・carol のうち誰か 1 人に 100 入金した後、送金を 1 回すると、送金は必ず実行でき、預金総額は 100 のまま」と主張しています。quint test で実行すると失敗します。失敗の理由を考え、仕様（bank_model）はそのままで、テストが主張する性質のほうを正しく直してください。ヒントを見る前に、--verbosity=3 --backend=typescript で失敗した実行を見てみましょう。',
  prelude: 'bank_model',
  cmd: 'test',
  starterCode: `module ex9_1 {
  import bank_model.*

  run transferKeepsTotalTest = {
    nondet a = ACCOUNTS.oneOf()
    nondet b = ACCOUNTS.oneOf()
    nondet n = 1.to(150).oneOf()
    val before = openAll(ACCOUNTS).credit(a, 100)
    val tx = Transfer({ src: a, dst: b, amount: n })
    all {
      assert(canApply(before, tx)),
      assert(total(applyTx(before, tx)) == 100),
    }
  }
}`,
  hint: '送金が実行できないのは、どんなときでしょうか。a と b が同じとき、n が 100 より大きいとき、です。「実行できるのは、ちょうどそのときだけ」と「実行できるなら、総額は変わらない」の 2 つに分けて書きます。',
  solutionCode: `module ex9_1 {
  import bank_model.*

  run transferKeepsTotalTest = {
    nondet a = ACCOUNTS.oneOf()
    nondet b = ACCOUNTS.oneOf()
    nondet n = 1.to(150).oneOf()
    val before = openAll(ACCOUNTS).credit(a, 100)
    val tx = Transfer({ src: a, dst: b, amount: n })
    all {
      // 送金が実行できるのは、送金先が別の口座で、残高が足りるときだけ
      assert(canApply(before, tx) == (a != b and n <= 100)),
      // 実行できるなら、預金総額は変わらない
      assert(canApply(before, tx) implies total(applyTx(before, tx)) == 100),
    }
  }
}`,
  solutionNote: '最初のテストは「どんな送金でも実行できる」と言っていましたが、自分への送金と残高を超える送金は断られます。直したテストは、「実行できる条件」と「実行したときに成り立つこと」を分けて書いています。1 つ目の assert は、条件が強すぎても弱すぎても失敗するので、業務ルールをそのまま言い当てる性質になっています。',
}

const ex9_2 = {
  title: '演習 9.2：テストを先に書いて、仕様を直す',
  prompt: '新しい業務ルール「1 回の出金・送金は LIMIT（50）まで。入金に上限はない」を入れることになりました。テストは先に書いてあります。quint test がすべて通るように、allowed の定義を直してください。もとの業務ルール（canApply）は、そのまま守る必要があります。',
  prelude: 'bank_model',
  cmd: 'test',
  starterCode: `module ex9_2 {
  import bank_model.*

  /// 1 回の出金・送金の上限
  pure val LIMIT = 50

  /// 上限つきの業務ルール（TODO: まだ上限を確かめていない）
  pure def allowed(b: Balances, tx: Tx): bool = canApply(b, tx)

  pure val rich: Balances = Map("alice" -> 500, "bob" -> 0, "carol" -> 0)

  run withdrawAtLimitTest =
    assert(allowed(rich, Withdraw({ account: "alice", amount: 50 })))
  run withdrawOverLimitTest =
    assert(not(allowed(rich, Withdraw({ account: "alice", amount: 51 }))))
  run transferOverLimitTest =
    assert(not(allowed(rich, Transfer({ src: "alice", dst: "bob", amount: 51 }))))
  run depositHasNoLimitTest =
    assert(allowed(rich, Deposit({ account: "bob", amount: 1000 })))
  run limitDoesNotSkipBalanceCheckTest =
    assert(not(allowed(rich, Withdraw({ account: "bob", amount: 10 }))))
}`,
  hint: 'canApply(b, tx) に、「取引の種類ごとの上限の確認」を and でつなぎます。取引の種類で場合分けするには match を使います。',
  solutionCode: `module ex9_2 {
  import bank_model.*

  /// 1 回の出金・送金の上限
  pure val LIMIT = 50

  /// 上限つきの業務ルール
  pure def allowed(b: Balances, tx: Tx): bool = and {
    canApply(b, tx),
    match tx {
      | Deposit(_) => true
      | Withdraw(w) => w.amount <= LIMIT
      | Transfer(t) => t.amount <= LIMIT
    },
  }

  pure val rich: Balances = Map("alice" -> 500, "bob" -> 0, "carol" -> 0)

  run withdrawAtLimitTest =
    assert(allowed(rich, Withdraw({ account: "alice", amount: 50 })))
  run withdrawOverLimitTest =
    assert(not(allowed(rich, Withdraw({ account: "alice", amount: 51 }))))
  run transferOverLimitTest =
    assert(not(allowed(rich, Transfer({ src: "alice", dst: "bob", amount: 51 }))))
  run depositHasNoLimitTest =
    assert(allowed(rich, Deposit({ account: "bob", amount: 1000 })))
  run limitDoesNotSkipBalanceCheckTest =
    assert(not(allowed(rich, Withdraw({ account: "bob", amount: 10 }))))
}`,
  solutionNote: '仕様の変更でも、テストを先に書くやり方はそのまま使えます。境界の値（ちょうど 50 と 51）を両方テストしておくと、「<」と「<=」の取り違えにも気づけます。最後のテストは、上限を足したときに、もとの残高の確認を消してしまっていないかを確かめています。',
}
</script>

## 章末ハンズオン演習

<ExerciseBox v-bind="ex9_1" />

<ExerciseBox v-bind="ex9_2" />

---

## まとめ

- `run` は、アクションを `then` でつないだ筋書きで、`expect` / `fail` / `reps` / `assert` と組み合わせてテストを書く。`quint test` は名前が `Test` で終わる `run` を実行する。
- `run` の中で `nondet` を使うと、ランダムなテスト（性質ベーステスト）になる。失敗したら、表示された `--seed` で再現し、`--verbosity=3` で中身を見る。
- `quint run --mbt --out-itf` で、仕様の実行を ITF（JSON）として書き出せる。各状態には、選ばれたアクションと `nondet` の値が入っている。
- モデルベーステストでは、トレースの依頼を実装に渡し、実装の状態が仕様の次の状態と一致するかを確かめる。仕様を、実装から観察できる形にしておくのがコツ。

次の [第10章：二相コミットによる銀行間送金](/chapters/10-two-phase-commit) では、ここまでの道具をすべて使って、この教材の到達点である分散プロトコルを検証します。
