# 第7章：並行性とインターリーブ

第6章までの銀行では、預け入れや送金が**1 ステップで完了**していました。つまり、「残高を確かめる」と「残高を書き換える」の間に、他の処理が割り込むことはありませんでした。現実のシステムはそうではありません。ATM やサーバーのスレッドは**何手順かに分けて**処理を進め、その手順の間に他の処理が入り込みます。

この章では、手順を分けた ATM を 2 台動かし、第3章の冒頭で話した「**誰も思いつかなかった混ざり方**」を Quint に見つけさせます。

## 7.1 1 ステップは「割り込まれない単位」

Quint の 1 ステップ（`step` の 1 回の実行）は、**途中で他の処理が割り込まない、不可分な単位**を表します。第4章の `execute` は、ガードの確認と残高の書き換えを 1 つのアクションに書いていました。これは「確認と書き換えが不可分に行われる」という**仮定**を置いていたことになります。

| 実装 | 仕様での書き方 |
| :--- | :--- |
| データベースの 1 つのトランザクション、`UPDATE ... WHERE balance >= n` | 1 つのアクション |
| 残高を `SELECT` してから、アプリで判定して `UPDATE` | 2 つのアクション（間に他の処理が入りうる） |
| 複数のスレッドが、ロックなしで共有の変数を読み書きする | 読み・書きごとに別のアクション |

並行処理の仕様を書くときは、**実装で割り込まれうる場所で、アクションを分ける**のが基本です。分けたアクションの間に、他のプロセスのアクションがどんな順番で挟まるか（**インターリーブ**）を、Quint が網羅的に、あるいはランダムに試します。

## 7.2 手順を分けた ATM を 2 台動かす

ATM の引き出しを、次の 2 手順に分けます。

1. `check`：口座の残高を確かめ、足りれば引き出しを**承認**する。
2. `dispense`：承認済みの引き出しについて、残高を減らし、**現金を出す**。

2 台の ATM がそれぞれ、いまどの手順にいるかを状態として持ちます。

```quint play:bank_model cmd="run; verify --max-steps=4" expect="fail; fail"
module atm_race {
  import bank_model.*

  type AtmId = str
  type Request = { account: Account, amount: int }
  type AtmState =
    | Idle
    | Approved(Request)

  pure val ATMS: Set[AtmId] = Set("atm1", "atm2")
  pure val INITIAL: Balances = Map("alice" -> 100, "bob" -> 0, "carol" -> 0)

  var balances: Balances
  var atms: AtmId -> AtmState
  var cashOut: int

  action init = all {
    balances' = INITIAL,
    atms' = ATMS.mapBy(_ => Idle),
    cashOut' = 0,
  }

  /// 手順 1：残高を確認して、引き出しを承認する
  action check(atm: AtmId, a: Account, n: int): bool = all {
    atms.get(atm) == Idle,
    n > 0,
    balances.get(a) >= n,
    atms' = atms.set(atm, Approved({ account: a, amount: n })),
    balances' = balances,
    cashOut' = cashOut,
  }

  /// 手順 2：承認済みの引き出しについて、残高を減らして現金を出す
  action dispense(atm: AtmId): bool = match atms.get(atm) {
    | Approved(req) => all {
        balances' = balances.debit(req.account, req.amount),
        cashOut' = cashOut + req.amount,
        atms' = atms.set(atm, Idle),
      }
    | Idle => all { false, balances' = balances, cashOut' = cashOut, atms' = atms }
  }

  action step = {
    nondet atm = ATMS.oneOf()
    nondet a = ACCOUNTS.oneOf()
    nondet n = 1.to(100).oneOf()
    any { check(atm, a, n), dispense(atm) }
  }

  invariant noNegative = ACCOUNTS.forall(a => balances.get(a) >= 0)

  /// 銀行の残高と、ATM から出た現金の合計は、最初の残高の合計に等しい
  invariant conservation = total(balances) + cashOut == total(INITIAL)
}
```

- 各 ATM の状態 `AtmState` は、待機中（`Idle`）か、承認済みの依頼を持っている（`Approved`）かのどちらかです。これは実装でいえば、各スレッドの**プログラムカウンタとローカル変数**にあたります。
- `dispense` の `match` では、`Idle` の分岐も `all { false, balances' = balances, ... }` と書いています。`any` と同じく、**`match` の分岐ごとに更新する変数をそろえる**必要があるためです。`false` が先頭にあるので、この分岐のアクションは実行できません。

`quint run` を実行すると、すぐに `noNegative` が破れます。

<TraceStep v-bind="traceRace" />

それぞれの ATM は、自分が確認した時点では正しい判断をしています。問題は、**確認（`check`）と出金（`dispense`）の間に、もう一方の ATM の出金が割り込んだ**ことです。これは「確認してから実行する（check-then-act）」と呼ばれる、並行処理の典型的なバグです。

::: tip TLC で最短の反例を見る
`quint verify atm_race.qnt --backend=tlc` を実行すると、TLC は幅優先で探すので、最短の 4 ステップの反例（たとえば、atm1 が 2 を承認、atm2 が 99 を承認、atm2 が出金、atm1 が出金）を、アクションの名前付きで表示します。2 台の ATM の状態と金額の組み合わせで状態の数が多いため、反例が出るまでに十数秒かかります。
:::

## 7.3 直し方 1：出金の直前にもう一度確かめる

直し方の 1 つは、出金の手順でも残高を確かめることです。出金の直前に残高が足りなくなっていたら、引き出しを取り消します。

```quint play:bank_model cmd="run; verify --max-steps=6"
module atm_recheck {
  import bank_model.*

  type AtmId = str
  type Request = { account: Account, amount: int }
  type AtmState =
    | Idle
    | Approved(Request)

  pure val ATMS: Set[AtmId] = Set("atm1", "atm2")
  pure val INITIAL: Balances = Map("alice" -> 100, "bob" -> 0, "carol" -> 0)

  var balances: Balances
  var atms: AtmId -> AtmState
  var cashOut: int

  action init = all {
    balances' = INITIAL,
    atms' = ATMS.mapBy(_ => Idle),
    cashOut' = 0,
  }

  action check(atm: AtmId, a: Account, n: int): bool = all {
    atms.get(atm) == Idle,
    n > 0,
    balances.get(a) >= n,
    atms' = atms.set(atm, Approved({ account: a, amount: n })),
    balances' = balances,
    cashOut' = cashOut,
  }

  /// 手順 2：出金の直前に残高をもう一度確かめ、足りれば残高を減らして現金を出す
  action dispense(atm: AtmId): bool = match atms.get(atm) {
    | Approved(req) => all {
        balances.get(req.account) >= req.amount,
        balances' = balances.debit(req.account, req.amount),
        cashOut' = cashOut + req.amount,
        atms' = atms.set(atm, Idle),
      }
    | Idle => all { false, balances' = balances, cashOut' = cashOut, atms' = atms }
  }

  /// 手順 2'：出金の直前に残高が足りなくなっていたら、取り消す
  action reject(atm: AtmId): bool = match atms.get(atm) {
    | Approved(req) => all {
        balances.get(req.account) < req.amount,
        atms' = atms.set(atm, Idle),
        balances' = balances,
        cashOut' = cashOut,
      }
    | Idle => all { false, balances' = balances, cashOut' = cashOut, atms' = atms }
  }

  action step = {
    nondet atm = ATMS.oneOf()
    nondet a = ACCOUNTS.oneOf()
    nondet n = 1.to(100).oneOf()
    any { check(atm, a, n), dispense(atm), reject(atm) }
  }

  invariant noNegative = ACCOUNTS.forall(a => balances.get(a) >= 0)
  invariant conservation = total(balances) + cashOut == total(INITIAL)
}
```

ここで大事なのは、`dispense` の「残高の確認」と「残高の書き換え」が**同じアクションの中**にあることです。つまり、この 2 つが不可分に行われるという仮定を置いています。実装では、データベースの `UPDATE accounts SET balance = balance - :n WHERE id = :id AND balance >= :n` のように、確認と書き換えを 1 つの操作で行う必要があります。**仕様で 1 つのアクションにまとめたものは、実装でも不可分にしなければならない**。これが、仕様から実装に持ち帰るべき設計上の約束です。

`check` での確認は、もはや安全のためには必要ありません。利用者に「残高が足りません」と早めに伝えるための、使い勝手のための確認です。

## 7.4 途中状態を含めた不変条件

手順を分けると、不変条件の書き方にも注意が要ります。送金を「送金元から引き落とす」と「送金先に入金する」の 2 手順に分け、2 つのワーカーで処理する仕様を考えます。

```quint play:bank_model cmd="run" expect="fail"
module transfer_2step {
  import bank_model.*

  type WorkerId = str
  type TransferReq = { src: Account, dst: Account, amount: int }
  type WorkerState =
    | Free
    | Moving(TransferReq)

  pure val WORKERS: Set[WorkerId] = Set("w1", "w2")
  pure val INITIAL: Balances = Map("alice" -> 100, "bob" -> 50, "carol" -> 0)

  var balances: Balances
  var workers: WorkerId -> WorkerState

  action init = all {
    balances' = INITIAL,
    workers' = WORKERS.mapBy(_ => Free),
  }

  /// 手順 1：送金元から引き落とし、送金中にする
  action begin(w: WorkerId, src: Account, dst: Account, n: int): bool = all {
    workers.get(w) == Free,
    canApply(balances, Transfer({ src: src, dst: dst, amount: n })),
    balances' = balances.debit(src, n),
    workers' = workers.set(w, Moving({ src: src, dst: dst, amount: n })),
  }

  /// 手順 2：送金先に入金し、送金を終える
  action finish(w: WorkerId): bool = match workers.get(w) {
    | Moving(t) => all {
        balances' = balances.credit(t.dst, t.amount),
        workers' = workers.set(w, Free),
      }
    | Free => all { false, balances' = balances, workers' = workers }
  }

  action step = {
    nondet w = WORKERS.oneOf()
    nondet src = ACCOUNTS.oneOf()
    nondet dst = ACCOUNTS.oneOf()
    nondet n = 1.to(100).oneOf()
    any { begin(w, src, dst, n), finish(w) }
  }

  invariant noNegative = ACCOUNTS.forall(a => balances.get(a) >= 0)

  /// 素朴な保存則：残高の合計は最初から変わらない
  invariant conservation = total(balances) == total(INITIAL)
}
```

```text
$ quint run transfer_2step.qnt --seed=0x1
An example execution:

[State 0]
{
  balances: Map("alice" -> 100, "bob" -> 50, "carol" -> 0),
  workers: Map("w1" -> Free, "w2" -> Free)
}

[State 1]
{
  balances: Map("alice" -> 59, "bob" -> 50, "carol" -> 0),
  workers:
    Map("w1" -> Free, "w2" -> Moving({ amount: 41, dst: "bob", src: "alice" }))
}

[violation] Found an issue (92ms at 11 traces/second).
  ❌ conservation
```

alice から bob への 41 の送金を始めたところで、`conservation` が破れました。しかし、これは**仕様のバグではありません**。41 は「送金中」としてワーカー w2 が持っていて、`finish` すれば bob に入金されます。破れたのは、**途中状態を考えていない不変条件**のほうです。

反例が出たとき、間違っているのは次のどちらかです。

- **仕様（システムの振る舞い）** が間違っている：直すべきバグ。
- **性質（不変条件）** が間違っている：本当に守りたいことを書けていない。

どちらなのかを決めるのは、Quint ではなく人です。この例では、「お金が消えも湧きもしない」という本当に守りたいことを、「口座の残高と、送金中のお金の合計が変わらない」と書き直すべきです（演習 7.2）。

::: info 途中状態は「どこかにあるお金」
分散システムや並行処理の不変条件では、「いま、どこにあるか」をすべて数えるのがコツです。口座の残高、送金中のお金、ATM から出た現金、ネットワーク上を移動中のメッセージに載っている金額。第10章の二相コミットでも、この考え方で保存則を書きます。
:::

---

<script setup>
const traceRace = {
  title: '2 台の ATM による二重引き出し',
  command: 'quint run atm_race.qnt --seed=0x68 --mbt',
  steps: [
    {
      action: 'init',
      state: {
        atms: 'Map("atm1" -> Idle, "atm2" -> Idle)',
        balances: 'Map("alice" -> 100, "bob" -> 0, "carol" -> 0)',
        cashOut: '0',
      },
      note: '初期状態です。alice の残高は 100、2 台の ATM はどちらも待機中です。',
    },
    {
      action: 'check("atm2", "alice", 41)',
      state: {
        atms: 'Map("atm1" -> Idle, "atm2" -> Approved({ account: "alice", amount: 41 }))',
        balances: 'Map("alice" -> 100, "bob" -> 0, "carol" -> 0)',
        cashOut: '0',
      },
      note: 'atm2 が alice の残高 100 を確かめ、41 の引き出しを承認しました。残高はまだ減っていません。',
    },
    {
      action: 'check("atm1", "alice", 75)',
      state: {
        atms: 'Map("atm1" -> Approved({ account: "alice", amount: 75 }), "atm2" -> Approved({ account: "alice", amount: 41 }))',
        balances: 'Map("alice" -> 100, "bob" -> 0, "carol" -> 0)',
        cashOut: '0',
      },
      note: '続いて atm1 も alice の残高を確かめます。atm2 はまだ出金していないので、残高は 100 のままです。75 ≤ 100 なので承認されます。2 台を合わせると 116 の引き出しが承認されました。',
    },
    {
      action: 'dispense("atm2")',
      state: {
        atms: 'Map("atm1" -> Approved({ account: "alice", amount: 75 }), "atm2" -> Idle)',
        balances: 'Map("alice" -> 59, "bob" -> 0, "carol" -> 0)',
        cashOut: '41',
      },
      note: 'atm2 が 41 を出金し、alice の残高は 59 になりました。atm1 の承認は、残高 100 のときの判断のまま残っています。',
    },
    {
      action: 'dispense("atm1")',
      state: {
        atms: 'Map("atm1" -> Idle, "atm2" -> Idle)',
        balances: 'Map("alice" -> -16, "bob" -> 0, "carol" -> 0)',
        cashOut: '116',
      },
      violated: ['noNegative'],
      note: 'atm1 が承認済みの 75 を出金し、残高は 59 - 75 = -16 になりました。cashOut 116 と残高 -16 の合計は 100 なので conservation は成り立っていますが、noNegative が破れています。',
    },
  ],
}

const ex7_1 = {
  title: '演習 7.1：口座のロックで二重引き出しを防ぐ',
  prompt: '7.3 節とは別の直し方として、口座のロックを使います。check で口座のロックを取り（ロック中の口座は check できない）、dispense でロックを外します。TODO の 3 か所を埋めて、quint verify（4 ステップまで）で反例が出ないようにしてください。',
  prelude: 'bank_model',
  cmd: 'verify --max-steps=4',
  starterCode: `module ex7_1 {
  import bank_model.*

  type AtmId = str
  type Request = { account: Account, amount: int }
  type AtmState =
    | Idle
    | Approved(Request)

  pure val ATMS: Set[AtmId] = Set("atm1", "atm2")
  pure val INITIAL: Balances = Map("alice" -> 100, "bob" -> 0, "carol" -> 0)

  var balances: Balances
  var atms: AtmId -> AtmState
  var cashOut: int
  /// ロック中の口座
  var locked: Set[Account]

  action init = all {
    balances' = INITIAL,
    atms' = ATMS.mapBy(_ => Idle),
    cashOut' = 0,
    locked' = Set(),
  }

  action check(atm: AtmId, a: Account, n: int): bool = all {
    atms.get(atm) == Idle,
    true, // TODO: 口座がロックされていないこと
    n > 0,
    balances.get(a) >= n,
    atms' = atms.set(atm, Approved({ account: a, amount: n })),
    balances' = balances,
    cashOut' = cashOut,
    locked' = locked, // TODO: 口座のロックを取る
  }

  action dispense(atm: AtmId): bool = match atms.get(atm) {
    | Approved(req) => all {
        balances' = balances.debit(req.account, req.amount),
        cashOut' = cashOut + req.amount,
        atms' = atms.set(atm, Idle),
        locked' = locked, // TODO: 口座のロックを外す
      }
    | Idle => all { false, balances' = balances, cashOut' = cashOut, atms' = atms, locked' = locked }
  }

  action step = {
    nondet atm = ATMS.oneOf()
    nondet a = ACCOUNTS.oneOf()
    nondet n = 1.to(100).oneOf()
    any { check(atm, a, n), dispense(atm) }
  }

  invariant noNegative = ACCOUNTS.forall(a => balances.get(a) >= 0)
  invariant conservation = total(balances) + cashOut == total(INITIAL)
}`,
  hint: 'ガードは not(locked.contains(a))、ロックを取るのは locked.union(Set(a))、外すのは locked.exclude(Set(req.account)) です。',
  solutionCode: `module ex7_1_solution {
  import bank_model.*

  type AtmId = str
  type Request = { account: Account, amount: int }
  type AtmState =
    | Idle
    | Approved(Request)

  pure val ATMS: Set[AtmId] = Set("atm1", "atm2")
  pure val INITIAL: Balances = Map("alice" -> 100, "bob" -> 0, "carol" -> 0)

  var balances: Balances
  var atms: AtmId -> AtmState
  var cashOut: int
  /// ロック中の口座
  var locked: Set[Account]

  action init = all {
    balances' = INITIAL,
    atms' = ATMS.mapBy(_ => Idle),
    cashOut' = 0,
    locked' = Set(),
  }

  action check(atm: AtmId, a: Account, n: int): bool = all {
    atms.get(atm) == Idle,
    not(locked.contains(a)),
    n > 0,
    balances.get(a) >= n,
    atms' = atms.set(atm, Approved({ account: a, amount: n })),
    balances' = balances,
    cashOut' = cashOut,
    locked' = locked.union(Set(a)),
  }

  action dispense(atm: AtmId): bool = match atms.get(atm) {
    | Approved(req) => all {
        balances' = balances.debit(req.account, req.amount),
        cashOut' = cashOut + req.amount,
        atms' = atms.set(atm, Idle),
        locked' = locked.exclude(Set(req.account)),
      }
    | Idle => all { false, balances' = balances, cashOut' = cashOut, atms' = atms, locked' = locked }
  }

  action step = {
    nondet atm = ATMS.oneOf()
    nondet a = ACCOUNTS.oneOf()
    nondet n = 1.to(100).oneOf()
    any { check(atm, a, n), dispense(atm) }
  }

  invariant noNegative = ACCOUNTS.forall(a => balances.get(a) >= 0)
  invariant conservation = total(balances) + cashOut == total(INITIAL)
}`,
  solutionNote: 'ロックを使う直し方（悲観的）は、承認から出金までの間、他の ATM がその口座を使えなくなります。7.3 節の直し方（楽観的）は、承認を取り消すことがある代わりに、ATM が待たされません。どちらも安全ですが、待ち時間と取り消しのどちらを許すかという設計の選択になります。',
}

const ex7_2 = {
  title: '演習 7.2：送金中のお金も数える保存則',
  prompt: '7.4 節の transfer_2step の conservation を、送金中のお金（ワーカーが持っている金額）も数える形に書き直してください。まず inFlight（ワーカーが送金中の金額の合計）を実装し、それを使って conservation を書きます。',
  prelude: 'bank_model',
  cmd: 'run',
  starterCode: `module ex7_2 {
  import bank_model.*

  type WorkerId = str
  type TransferReq = { src: Account, dst: Account, amount: int }
  type WorkerState =
    | Free
    | Moving(TransferReq)

  pure val WORKERS: Set[WorkerId] = Set("w1", "w2")
  pure val INITIAL: Balances = Map("alice" -> 100, "bob" -> 50, "carol" -> 0)

  var balances: Balances
  var workers: WorkerId -> WorkerState

  action init = all {
    balances' = INITIAL,
    workers' = WORKERS.mapBy(_ => Free),
  }

  action begin(w: WorkerId, src: Account, dst: Account, n: int): bool = all {
    workers.get(w) == Free,
    canApply(balances, Transfer({ src: src, dst: dst, amount: n })),
    balances' = balances.debit(src, n),
    workers' = workers.set(w, Moving({ src: src, dst: dst, amount: n })),
  }

  action finish(w: WorkerId): bool = match workers.get(w) {
    | Moving(t) => all {
        balances' = balances.credit(t.dst, t.amount),
        workers' = workers.set(w, Free),
      }
    | Free => all { false, balances' = balances, workers' = workers }
  }

  action step = {
    nondet w = WORKERS.oneOf()
    nondet src = ACCOUNTS.oneOf()
    nondet dst = ACCOUNTS.oneOf()
    nondet n = 1.to(100).oneOf()
    any { begin(w, src, dst, n), finish(w) }
  }

  /// ワーカーの状態が持っている送金中の金額（Free なら 0）
  pure def movingAmount(s: WorkerState): int =
    0 // TODO

  /// 送金中の金額の合計
  val inFlight: int = WORKERS.fold(0, (sum, w) => sum + movingAmount(workers.get(w)))

  invariant noNegative = ACCOUNTS.forall(a => balances.get(a) >= 0)

  invariant conservation = total(balances) == total(INITIAL) // TODO: 送金中のお金も数える
}`,
  hint: 'movingAmount は match s { | Moving(t) => t.amount | Free => 0 } です。conservation は total(balances) + inFlight == total(INITIAL) になります。',
  solutionCode: `module ex7_2_solution {
  import bank_model.*

  type WorkerId = str
  type TransferReq = { src: Account, dst: Account, amount: int }
  type WorkerState =
    | Free
    | Moving(TransferReq)

  pure val WORKERS: Set[WorkerId] = Set("w1", "w2")
  pure val INITIAL: Balances = Map("alice" -> 100, "bob" -> 50, "carol" -> 0)

  var balances: Balances
  var workers: WorkerId -> WorkerState

  action init = all {
    balances' = INITIAL,
    workers' = WORKERS.mapBy(_ => Free),
  }

  action begin(w: WorkerId, src: Account, dst: Account, n: int): bool = all {
    workers.get(w) == Free,
    canApply(balances, Transfer({ src: src, dst: dst, amount: n })),
    balances' = balances.debit(src, n),
    workers' = workers.set(w, Moving({ src: src, dst: dst, amount: n })),
  }

  action finish(w: WorkerId): bool = match workers.get(w) {
    | Moving(t) => all {
        balances' = balances.credit(t.dst, t.amount),
        workers' = workers.set(w, Free),
      }
    | Free => all { false, balances' = balances, workers' = workers }
  }

  action step = {
    nondet w = WORKERS.oneOf()
    nondet src = ACCOUNTS.oneOf()
    nondet dst = ACCOUNTS.oneOf()
    nondet n = 1.to(100).oneOf()
    any { begin(w, src, dst, n), finish(w) }
  }

  /// ワーカーの状態が持っている送金中の金額（Free なら 0）
  pure def movingAmount(s: WorkerState): int = match s {
    | Moving(t) => t.amount
    | Free => 0
  }

  /// 送金中の金額の合計
  val inFlight: int = WORKERS.fold(0, (sum, w) => sum + movingAmount(workers.get(w)))

  invariant noNegative = ACCOUNTS.forall(a => balances.get(a) >= 0)

  invariant conservation = total(balances) + inFlight == total(INITIAL)
}`,
  solutionNote: 'inFlight は状態変数を読むので、pure の付かない val です（第1章の 1.6 節）。不変条件の中で使う「状態から計算できる値」は、このように val や def として名前を付けておくと、反例を読むときにも REPL で値を確かめられます。',
}
</script>

## 章末ハンズオン演習

<ExerciseBox v-bind="ex7_1" />

<ExerciseBox v-bind="ex7_2" />

---

## まとめ

- Quint の 1 ステップは不可分な単位である。実装で割り込まれうる場所で、アクションを分ける。
- 手順を分けると、他のプロセスの手順がその間に挟まる（インターリーブ）。「確認してから実行する」は、その典型的なバグを生む。
- 直し方は、実行の直前に確かめる（確認と書き換えを 1 つのアクションにまとめる）か、ロックで他のプロセスを待たせるか。仕様で 1 つのアクションにまとめたものは、実装でも不可分にする必要がある。
- 反例が出たら、仕様と性質のどちらが間違っているかを見極める。途中状態のある仕様では、「いまどこにあるか」をすべて数えて不変条件を書く。
- `match` の分岐ごとに、更新する状態変数をそろえる（実行できない分岐は `all { false, ... }`）。

ここまでは「悪いことが起きない」（安全性）だけを確かめてきました。次の [第8章：時相性質と公平性](/chapters/08-temporal) では、「良いことがいつか必ず起きる」（活性）を検査します。
