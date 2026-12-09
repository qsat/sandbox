# 第10章：二相コミットによる銀行間送金

いよいよ、この教材の到達点です。ここまでの銀行は 1 つでした。この章では、**別々の銀行にある口座の間**でお金を送ります。east 銀行にある alice の口座から、west 銀行にある bob の口座へ 30 を送る、という送金です。

2 つの銀行は、別々のコンピュータで動いています。一方が「引き落としました」と言っても、もう一方が「入金できません」と言うかもしれません。片方だけが実行されれば、お金は消えるか湧いて出ます。これを防ぐ定番の方法が**二相コミット**（two-phase commit, 2PC）です。

この章では、第1章から積み上げてきた道具をすべて使います。

| 使うもの | 章 |
| --- | --- |
| 型でドメインを表す（列挙型・マップ・集合） | 第1章・第2章 |
| 性質を先に決める | 第3章 |
| 状態機械として書く（`var` / `action` / `nondet`） | 第4章 |
| ランダムシミュレーションで反例を探す | 第5章 |
| モデル検査で網羅的に確かめる | 第6章 |
| 途中状態を含めて考える（インターリーブ） | 第7章 |
| 活性と公平性 | 第8章 |

## 10.1 ゴールから逆算する：守りたい性質

第3章で学んだとおり、仕様を書く前に、**何が守られていれば正しいのか**を決めます。銀行間送金で守りたいことは 3 つです。

1. **合意**：一方の銀行が送金を実行し、もう一方が取り消す、ということは起きない。
2. **保存則**：送金が決着したら、alice と bob の残高の合計は、最初と同じ。
3. **活性**：送金は、いつか必ず決着する（実行されるか、取り消される）。

1 と 2 は「悪いことは起きない」（安全性）、3 は「良いことはいつか起きる」（活性）です。これを Quint で書くと、次のようになります（変数は 10.3 節で定義します）。

```quint
/// すべての銀行が決着した
val allDecided = BANKS.forall(b => bank.get(b) == Committed or bank.get(b) == Aborted)

/// 合意：実行した銀行と、取り消した銀行が同時にいることはない
val agreement = not(and {
  BANKS.exists(b => bank.get(b) == Committed),
  BANKS.exists(b => bank.get(b) == Aborted),
})

/// 保存則：決着したら、お金は増えも減りもしていない
val conservation = allDecided implies (alice + bob == ALICE0 + BOB0 and held == 0)

/// 活性：いつか必ず、すべての銀行が決着する
temporal eventuallyDecided = eventually(allDecided)
```

性質を先に書くと、**仕様に何が必要か**が見えてきます。各銀行が「実行した／取り消した」という状態（`bank`）を持つこと、east 銀行が送金のために押さえているお金（`held`）を表すこと、です。

## 10.2 二相コミットのしくみ

二相コミットには、2 つの銀行（**参加者**）のほかに、**調整役**（ここでは決済センター）が登場します。

::: tip たとえ：結婚式の「誓います」
二相コミットは、結婚式に似ています。司会者（調整役）は、まず 2 人それぞれに「誓いますか」と尋ねます（**第 1 相：投票**）。2 人とも「誓います」と答えたときだけ、司会者は「夫婦となったことを宣言します」と告げます（**第 2 相：決定**）。どちらかが答えなかったり断ったりしたら、式は取りやめです。

大事なのは、**「誓います」と答えた後は、自分の判断で取り消せない**ことです。答えた人は、司会者の宣言を待つしかありません。
:::

銀行間送金に当てはめると、次のようになります。

1. **投票**：east 銀行は、alice の口座から 30 を**押さえて**（引き出せないようにして）から「実行できます」と投票します。west 銀行は、bob の口座に入金できることを確かめてから「実行できます」と投票します。どちらの銀行も、投票の前なら自分の判断で断れます（口座が凍結されている、など）。
2. **決定**：調整役は、両方から「実行できます」を受け取ったら、**実行**を決めて知らせます。まだ決めていなければ、いつでも**取り消し**を決めてかまいません（返事が来ない、など）。
3. **実行・取り消し**：銀行は、調整役の決定を受け取ったら、そのとおりにします。east は押さえていたお金を送り出すか alice に戻し、west は bob に入金するか何もしません。

メッセージは、`msgs` という**集合**に入れて表します。送ったメッセージは集合に残り続けるので、「失われず、遅れて何度でも届きうる」ネットワークを表したことになります。届く順番は決まっていません。第7章のインターリーブと同じく、どの順で受け取るかは Quint が全部試してくれます。

## 10.3 仕様を書く

10.1 節の性質と、10.2 節のしくみを、1 つのモジュールにまとめます。

```quint play cmd="run --invariant=safety; verify --invariant=safety; verify --backend=tlc --invariant=safety" expect="ok; ok; ok" prelude-source="interbank_2pc"
module interbank_2pc {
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
}
```

ドメインモデルとして読むと、次のようになっています。

| Quint | 銀行間送金での意味 |
| --- | --- |
| `BankState`（`Working` / `Prepared` / `Committed` / `Aborted`） | 各銀行から見た、この送金の状態 |
| `CoordState`（`Undecided` / `DecidedCommit` / `DecidedAbort`） | 決済センターの決定 |
| `Msg` | 銀行と決済センターの間でやり取りする電文 |
| `held` | east 銀行が、alice の口座から押さえている額 |
| `votes` | 決済センターが受け取った「実行できます」 |
| `refuse(b)` | 投票前の銀行が断る |
| `decideAbort` | 決済センターのタイムアウト |

3 つのコマンドで、安全性（`safety`）を確かめます。

```text
$ quint run interbank_2pc.qnt --invariant=safety
[ok] No violation found (...).

$ quint verify interbank_2pc.qnt --invariant=safety
[ok] No violation found (...).

$ quint verify interbank_2pc.qnt --backend=tlc --invariant=safety
[ok] No violation found (...).
```

ランダムシミュレーション、Apalache（既定では 10 ステップまで）、TLC（到達できるすべての状態）のどれでも、合意と保存則が破れないことが確かめられました。この仕様の到達できる状態は数十個しかないので、TLC の検査は 1 秒もかかりません。

::: info 第 2 相の途中では、お金はどこにある？
`conservation` は「**決着したら**」という条件付きです。決着する前、たとえば west だけが実行して bob に入金した直後は、east はまだ 30 を押さえたままなので、`alice + held + bob` は 130 になります。途中状態でも成り立つ保存則を書くには、決済センターの勘定を考える必要があります（演習 10.1）。
:::

## 10.4 活性を確かめる

次に、「いつか必ず決着する」を確かめます。第8章で学んだとおり、時相性質の検査には TLC を使います。

```quint play:interbank_2pc cmd="verify --backend=tlc --temporal=eventuallyDecided; verify --backend=tlc --temporal=fairDecided" expect="fail; ok"
module interbank_liveness {
  import interbank_2pc.*
}
```

`interbank_liveness` は、10.3 節のモジュールを読み込んだだけのモジュールです（このコードブロックからダウンロードするファイルには、10.3 節のモジュールも入っています）。

公平性のない `eventuallyDecided` は、足踏みの反例で破れます。

```text
$ quint verify interbank_liveness.qnt --backend=tlc --temporal=eventuallyDecided
...
State 4: <refuse("west") ...>
/\ bank = [ east |-> [Prepared |-> ...], west |-> [Aborted |-> ...] ]
/\ msgs = {[PreparedMsg |-> "east"], [AbortMsg |-> ...]}
/\ coord = [DecidedAbort |-> ...]
...
State 5: Stuttering

[violation] Found an issue (...).
```

決済センターは取り消しを決めて知らせたのに、east 銀行がその知らせを読まないまま、時間だけが過ぎています。第8章の `transfer_queue` と同じ形の反例です。

「各銀行と決済センターの処理のループは止まらない」という弱公平性を仮定した `fairDecided` は成り立ちます。

```text
$ quint verify interbank_liveness.qnt --backend=tlc --temporal=fairDecided
...
[ok] No violation found (...).
```

::: tip 活性を支えているのは、決済センターのタイムアウト
`decideAbort` がなかったら、どうなるでしょうか。west が投票前に断ると、決済センターには west の投票が永遠に届きません。決済センターは実行も取り消しも決められず、east は 30 を押さえたまま待ち続けます。公平性を仮定しても、実行できるアクションがなければ何も起きません。演習 10.2 で、この状況を実際に確かめます。
:::

## 10.5 壊れた改良：待ちきれない銀行

運用を始めてみると、east 銀行の窓口から苦情が来ました。「投票した後、決済センターの返事がなかなか来ないことがある。その間、alice さんのお金が引き出せない。**一定時間待っても返事がなければ、自分で取り消して alice さんに返したい**」

もっともな要望に見えます。仕様に足してみます。

```quint play:interbank_2pc cmd="run --step=stepWithTimeout --invariant=safety; verify --step=stepWithTimeout --invariant=safety" expect="fail; fail"
module interbank_timeout {
  import interbank_2pc.*

  /// 「実行できます」と言った後、待ちきれなくなった銀行が自分で取り消す
  action giveUp(b: Bank): bool = all {
    bank.get(b) == Prepared,
    bank' = bank.set(b, Aborted),
    alice' = if (b == "east") alice + held else alice,
    held' = if (b == "east") 0 else held,
    bob' = bob, coord' = coord, votes' = votes, msgs' = msgs,
  }

  action stepWithTimeout = any {
    step,
    nondet b = BANKS.oneOf()
    giveUp(b),
  }
}
```

`step` はもとのモジュールのものをそのまま使い、`giveUp` を加えた `stepWithTimeout` を作りました。`--step=stepWithTimeout` で、`step` の代わりにこちらを使って検査します。

```text
$ quint verify interbank_timeout.qnt --step=stepWithTimeout --invariant=safety
...
[violation] Found an issue (...).
  ❌ safety
error: found a counterexample
```

Apalache は、短い反例から順に探すので、いちばん短い 7 ステップの反例を見つけてくれます。1 ステップずつ読んでみましょう。

<TraceStep v-bind="traceGiveUp" />

最後の状態では、west は実行し、east は取り消しています。合意が破れ、alice は 100 のまま、bob は 30 を受け取りました。**30 が湧いて出ています**。

問題は、east が**「実行できます」と投票した後に**、自分の判断で取り消したことです。east が待ちきれなくなった時点で、決済センターはすでに実行を決め、west はそれに従っていました。east には、それを知る方法がありません。10.2 節のたとえでいえば、「誓います」と答えた後で、司会者の宣言を聞かずに式場から帰ってしまったのです。

## 10.6 直す：決めるのは調整役だけ

二相コミットの鉄則は、**投票した参加者は、自分では決めない**ことです。待ちきれなくなったら、**決済センターに取り消しを頼む**ことしかできません。決済センターは、まだ決めていなければ取り消しを決め、すでに実行を決めていれば、その決定を知らせ直します。

```quint play:interbank_2pc cmd="verify --backend=tlc --step=stepWithTimeout --invariant=safety; verify --backend=tlc --step=stepWithTimeout --temporal=fairDecidedWithTimeout" expect="ok; ok"
module interbank_timeout_fixed {
  import interbank_2pc.*

  /// 待ちきれなくなった銀行は、自分では決めずに、調整役に取り消しを頼む
  action timeout(b: Bank): bool = all {
    bank.get(b) == Prepared,
    coord == Undecided,
    coord' = DecidedAbort,
    msgs' = msgs.union(Set(AbortMsg)),
    alice' = alice, held' = held, bob' = bob, bank' = bank, votes' = votes,
  }

  action stepWithTimeout = any {
    step,
    nondet b = BANKS.oneOf()
    timeout(b),
  }

  temporal fairDecidedWithTimeout = weakFair(stepWithTimeout, vars) implies eventuallyDecided
}
```

`timeout` は、銀行の状態（`bank`）を変えません。変わるのは決済センターの決定（`coord`）だけです。銀行は、決済センターから届いた決定（`AbortMsg`）を受け取って、はじめて取り消します。仕様の上では「頼む」と「決める」を 1 ステップにまとめていますが、決定を下すのは決済センターだけ、という形は守られています。

```text
$ quint verify interbank_timeout_fixed.qnt --backend=tlc --step=stepWithTimeout --invariant=safety
...
[ok] No violation found (...).

$ quint verify interbank_timeout_fixed.qnt --backend=tlc --step=stepWithTimeout --temporal=fairDecidedWithTimeout
...
[ok] No violation found (...).
```

到達できるすべての状態で合意と保存則が成り立ち、公平性のもとで送金は必ず決着します。これで、この教材のゴールに到達しました。

## 10.7 二相コミットの限界と、その先

二相コミットにも弱点があります。**投票した後に決済センターが止まると、銀行は待ち続けるしかありません**（ブロッキング）。10.6 節のとおり、銀行は自分では決められないからです。この仕様では、決済センターは止まらないと仮定しています（`weakFair` で、決済センターの処理も必ず進むとしています）。

決済センターが止まることまで考えると、決定そのものを複数のコンピュータで多数決にする、Paxos Commit のようなプロトコルが必要になります。そうしたプロトコルも、この章と同じ手順で検証できます。

1. 守りたい性質（合意・保存則・活性）を先に書く。
2. 参加者・メッセージ・状態を型で表し、各参加者の動きをアクションとして書く。
3. 現実に起きうること（メッセージの遅れ、タイムアウト、停止）を `nondet` と `any` で入れる。
4. シミュレーションとモデル検査で反例を探し、反例を 1 ステップずつ読んで設計を直す。
5. 活性は、実装が本当に保証できる公平性だけを仮定して確かめる。

::: info この章の仕様の元になったもの
この章の仕様は、TLA+ の有名な例である Lamport の `TwoPhase`（トランザクションのコミットの仕様）を、銀行間送金の言葉に置き換えたものです。TLA+ の例を読むときも、この教材で学んだ Quint の読み方がそのまま使えます。
:::

<script setup>
const traceGiveUp = {
  title: '投票した後で、east 銀行が自分で取り消すと…',
  command: 'quint verify interbank_timeout.qnt --step=stepWithTimeout --invariant=safety',
  steps: [
    {
      action: 'init',
      state: {
        alice: '100', held: '0', bob: '0',
        bank: 'Map("east" -> Working, "west" -> Working)',
        coord: 'Undecided', votes: 'Set()', msgs: 'Set()',
      },
      note: '初期状態です。alice の残高は 100、bob は 0 です。',
    },
    {
      action: 'eastPrepare',
      state: {
        alice: '70', held: '30', bob: '0',
        bank: 'Map("east" -> Prepared, "west" -> Working)',
        coord: 'Undecided', votes: 'Set()', msgs: 'Set(PreparedMsg("east"))',
      },
      note: 'east 銀行が alice の口座から 30 を押さえ、「実行できます」と投票しました。',
    },
    {
      action: 'westPrepare',
      state: {
        alice: '70', held: '30', bob: '0',
        bank: 'Map("east" -> Prepared, "west" -> Prepared)',
        coord: 'Undecided', votes: 'Set()', msgs: 'Set(PreparedMsg("east"), PreparedMsg("west"))',
      },
      note: 'west 銀行も「実行できます」と投票しました。',
    },
    {
      action: 'receiveVote("west")',
      state: {
        alice: '70', held: '30', bob: '0',
        bank: 'Map("east" -> Prepared, "west" -> Prepared)',
        coord: 'Undecided', votes: 'Set("west")', msgs: 'Set(PreparedMsg("east"), PreparedMsg("west"))',
      },
      note: '決済センターが west の投票を受け取りました。',
    },
    {
      action: 'receiveVote("east")',
      state: {
        alice: '70', held: '30', bob: '0',
        bank: 'Map("east" -> Prepared, "west" -> Prepared)',
        coord: 'Undecided', votes: 'Set("east", "west")', msgs: 'Set(PreparedMsg("east"), PreparedMsg("west"))',
      },
      note: 'east の投票も受け取りました。両方の投票がそろいました。',
    },
    {
      action: 'decideCommit',
      state: {
        alice: '70', held: '30', bob: '0',
        bank: 'Map("east" -> Prepared, "west" -> Prepared)',
        coord: 'DecidedCommit', votes: 'Set("east", "west")', msgs: 'Set(CommitMsg, PreparedMsg("east"), PreparedMsg("west"))',
      },
      note: '決済センターが実行を決め、「実行してください」を送りました。ここまでは正しい二相コミットです。',
    },
    {
      action: 'receiveCommit("west")',
      state: {
        alice: '70', held: '30', bob: '30',
        bank: 'Map("east" -> Prepared, "west" -> Committed)',
        coord: 'DecidedCommit', votes: 'Set("east", "west")', msgs: 'Set(CommitMsg, PreparedMsg("east"), PreparedMsg("west"))',
      },
      note: 'west が決定を受け取り、bob に 30 を入金しました。east にはまだ決定が届いていません（メッセージの遅れ）。',
    },
    {
      action: 'giveUp("east")',
      state: {
        alice: '100', held: '0', bob: '30',
        bank: 'Map("east" -> Aborted, "west" -> Committed)',
        coord: 'DecidedCommit', votes: 'Set("east", "west")', msgs: 'Set(CommitMsg, PreparedMsg("east"), PreparedMsg("west"))',
      },
      note: '待ちきれなくなった east が、自分で取り消して 30 を alice に戻しました。west は実行済みなので合意が破れ、合計は 130 になりました。',
      violated: ['safety'],
    },
  ],
}

const ex10_1 = {
  title: '演習 10.1：途中でも成り立つ保存則',
  prompt: '10.3 節の conservation は「決着したら」という条件付きでした。どの状態でも成り立つ保存則 alwaysConserved を書きたいのですが、雛形の素朴な式は TLC で反例が出ます。反例を読み、決済センターの「仮勘定」clearing を定義して、alwaysConserved がすべての到達できる状態で成り立つようにしてください。clearing は、east が実行して送り出したお金と、west が実行して bob に届けたお金の差です（マイナスになってもかまいません）。',
  prelude: 'interbank_2pc',
  cmd: 'verify --backend=tlc --invariant=alwaysConserved',
  starterCode: `module ex10_1 {
  import interbank_2pc.*

  /// 決済センターの仮勘定（TODO: 定義する）
  val clearing = 0

  val alwaysConserved = alice + held + clearing + bob == ALICE0 + BOB0
}`,
  hint: '反例では、west が先に実行して bob に 30 を入金し、east はまだ 30 を押さえたままになっています。このとき、決済センターは west に 30 を「立て替えて」いると考えます。east が実行すると、押さえていた 30 が決済センターに入ります。',
  solutionCode: `module ex10_1 {
  import interbank_2pc.*

  /// 決済センターの仮勘定：east から受け取ったお金と、west に渡したお金の差
  val clearing =
    (if (bank.get("east") == Committed) AMOUNT else 0)
      - (if (bank.get("west") == Committed) AMOUNT else 0)

  val alwaysConserved = alice + held + clearing + bob == ALICE0 + BOB0
}`,
  solutionNote: '途中状態を含めた保存則には、「お金が今どこにあるか」をすべて数え上げる必要があります。第7章の ATM で、引き出し途中のお金を数えたのと同じ考え方です。west が先に実行すると、仮勘定は -30 になります。これは、決済センターが一時的に立て替えていることを表しています。現実の銀行間決済でも、こうした「仮勘定」や「未達」の勘定で、途中のお金を管理しています。',
}

const ex10_2 = {
  title: '演習 10.2：調整役のタイムアウトがないと',
  prompt: '雛形の step2 は、10.3 節の step から決済センターの decideAbort を外したものです。TLC で fairDecided2 を検査すると、公平性を仮定しているのに反例が出ます。反例を読んで、なぜ決着しないのかを説明してください。そのうえで、決済センターのタイムアウト coordTimeout（まだ全員の投票がそろっていなければ、取り消しを決めてよい）を定義して step2 に加え、fairDecided2 が成り立つようにしてください。',
  prelude: 'interbank_2pc',
  cmd: 'verify --backend=tlc --step=step2 --temporal=fairDecided2',
  starterCode: `module ex10_2 {
  import interbank_2pc.*

  /// 決済センターが取り消しを決める手段のない step（decideAbort を外した）
  action step2 = any {
    eastPrepare,
    westPrepare,
    decideCommit,
    nondet b = BANKS.oneOf()
    any { refuse(b), receiveVote(b), receiveCommit(b), receiveAbort(b) },
  }

  temporal fairDecided2 = weakFair(step2, vars) implies eventuallyDecided
}`,
  hint: '反例では、一方の銀行が投票前に断り、もう一方は投票しています。決済センターの投票は片方しかそろわないので、decideCommit は実行できません。coordTimeout のガードは「coord == Undecided」と「votes != BANKS」です。',
  solutionCode: `module ex10_2 {
  import interbank_2pc.*

  /// 決済センターのタイムアウト：まだ全員の投票がそろっていなければ、取り消しを決めてよい
  action coordTimeout = all {
    coord == Undecided,
    votes != BANKS,
    coord' = DecidedAbort,
    msgs' = msgs.union(Set(AbortMsg)),
    alice' = alice, held' = held, bob' = bob, bank' = bank, votes' = votes,
  }

  action step2 = any {
    eastPrepare,
    westPrepare,
    decideCommit,
    coordTimeout,
    nondet b = BANKS.oneOf()
    any { refuse(b), receiveVote(b), receiveCommit(b), receiveAbort(b) },
  }

  temporal fairDecided2 = weakFair(step2, vars) implies eventuallyDecided
}`,
  solutionNote: '断った銀行は、そのことを決済センターに知らせません。決済センターは「返事が来ない」ことしか分からないので、タイムアウトで取り消しを決めるしかありません。第8章で見たとおり、公平性は「できるなら、いつかはする」という仮定なので、実行できるアクションがなければ何も起きません。活性を示すには、どの状態からも決着に向かえるアクションを用意しておく必要があります。なお、断ったときに「実行できません」と投票するメッセージを足す設計もあります。その場合でも、返事が届かないことに備えて、タイムアウトは必要です。',
}
</script>

## 章末ハンズオン演習

<ExerciseBox v-bind="ex10_1" />

<ExerciseBox v-bind="ex10_2" />

---

## まとめ

- 分散プロトコルの検証も、**守りたい性質を先に書く**ところから始める。銀行間送金では、合意・保存則・活性の 3 つ。
- 二相コミットは「投票」と「決定」の 2 段階で、全員が「実行できます」と投票したときだけ実行する。投票した参加者は、自分では決めない。
- メッセージを集合で表すと、遅れや順番の入れ替わりを、Quint が自動的にすべて試してくれる。
- もっともらしい「改良」（投票後のタイムアウトによる取り消し）が合意を壊すことを、Quint は 7 ステップの反例で示してくれる。反例を読めば、直すべき設計の誤りが分かる。
- 活性には、公平性の仮定と、どの状態からも決着に向かえるアクション（決済センターのタイムアウト）の両方が必要。

## おわりに

お疲れさまでした。この教材では、銀行という 1 つのドメインを使って、次のことを学びました。

- **第1部**：Quint の型と関数で、銀行のドメインを書く。
- **第2部**：状態機械として振る舞いを書き、不変条件をシミュレーションとモデル検査で確かめる。
- **第3部**：並行性・活性・実装とのつなぎ方を学び、分散プロトコルを検証する。

仕様を書くことは、コードを書く前に**設計を実行してみる**ことです。テストでは思いつかなかった実行の順番を、Quint が見つけてくれます。ふだんの仕事で「この処理、途中で別の処理が割り込んだらどうなるだろう」「この 2 つのサービス、片方だけ成功したらどうなるだろう」と思ったら、それが Quint で小さな仕様を書いてみるきっかけです。
