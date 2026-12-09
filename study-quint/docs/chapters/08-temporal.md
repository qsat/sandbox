# 第8章：時相性質と公平性

第7章までは、「悪いことは決して起きない」という**安全性**だけを確かめてきました。しかし第3章で見たとおり、安全性だけでは「何もしない仕様」を排除できません。この章では、「良いことはいつか必ず起きる」という**活性**を、時相性質として書いて検査します。

## 8.1 安全性では言えないこと

銀行に「送金の依頼を受け付けて、後で処理する」仕組みを入れます。客が依頼を出し（`submit`）、銀行がそれを処理するか（`process`）、残高不足なら断ります（`reject`）。

```quint play:bank_model cmd="verify --backend=tlc --temporal=eventuallyResolved; verify --backend=tlc --temporal=fairResolved" expect="fail; ok"
module transfer_queue {
  import bank_model.*

  type ReqId = int
  type Status =
    | NotSubmitted
    | Pending
    | Done
    | Rejected

  /// 依頼の内容（客が出す依頼は決まっていて、いつ出すかだけが決まっていない）
  pure val REQUESTS: ReqId -> Tx = Map(
    1 -> Transfer({ src: "alice", dst: "bob", amount: 30 }),
    2 -> Transfer({ src: "bob", dst: "carol", amount: 50 }),
    3 -> Withdraw({ account: "alice", amount: 60 }),
  )
  pure val IDS: Set[ReqId] = REQUESTS.keys()

  var balances: Balances
  var status: ReqId -> Status

  action init = all {
    balances' = Map("alice" -> 100, "bob" -> 0, "carol" -> 0),
    status' = IDS.mapBy(_ => NotSubmitted),
  }

  action submit(id: ReqId): bool = all {
    status.get(id) == NotSubmitted,
    status' = status.set(id, Pending),
    balances' = balances,
  }

  action process(id: ReqId): bool = all {
    status.get(id) == Pending,
    canApply(balances, REQUESTS.get(id)),
    balances' = applyTx(balances, REQUESTS.get(id)),
    status' = status.set(id, Done),
  }

  action reject(id: ReqId): bool = all {
    status.get(id) == Pending,
    not(canApply(balances, REQUESTS.get(id))),
    balances' = balances,
    status' = status.set(id, Rejected),
  }

  action step = {
    nondet id = IDS.oneOf()
    any { submit(id), process(id), reject(id) }
  }

  invariant noNegative = ACCOUNTS.forall(a => balances.get(a) >= 0)

  /// 活性：保留中の依頼は、いつか必ず保留でなくなる
  temporal eventuallyResolved =
    IDS.forall(id => (status.get(id) == Pending) leadsTo (status.get(id) != Pending))

  /// 公平性を仮定したうえでの活性
  temporal fairResolved =
    weakFair(step, (balances, status)) implies eventuallyResolved
}
```

この仕様で `noNegative` は成り立ちます。しかし、銀行が依頼を**いつまでも処理しない**としても、`noNegative` は成り立ったままです。「依頼はいつか必ず処理される（か断られる）」は、どの 1 つの状態を見ても判定できません。**状態の列全体**についての性質だからです。

## 8.2 時相演算子

状態の列全体についての性質は、`temporal` で宣言し、**時相演算子**を使って書きます。

| 書き方 | 意味 |
| :--- | :--- |
| `always(P)` | どの時点でも P が成り立つ（不変条件と同じ） |
| `eventually(P)` | いつか P が成り立つ時点が来る |
| `P leadsTo Q` | P が成り立ったら、その後いつか必ず Q が成り立つ |
| `always(eventually(P))` | P が成り立つ時点が、何度でも繰り返し来る |
| `weakFair(A, vars)` | A が実行できる状態がずっと続くなら、A はいつか実行される（8.4 節） |

`eventuallyResolved` は「どの依頼 `id` についても、保留（`Pending`）になったら、その後いつか必ず保留でなくなる」という意味です。

時相性質の検査には、TLC を使います。

```bash
quint verify transfer_queue.qnt --backend=tlc --temporal=eventuallyResolved
```

::: warning Apalache の時相性質の検査は実験的
`--backend` を付けずに `--temporal` を指定すると、Apalache が「時相性質の扱いは実験的なので、TLC を使ってください」という確認を求めてきます。この教材では、時相性質はすべて `--backend=tlc` で検査します。
:::

## 8.3 足踏みの反例

`eventuallyResolved` を検査すると、反例が出ます。

<TraceStep v-bind="traceStutter" />

TLC の出力では、`status` が `<< ..., ..., ... >>` のように並んで表示されます。キーが 1, 2, 3 のマップは、TLA+ では「1 番目、2 番目、3 番目」の並びとして表示されるためです。

反例の最後は `State 7: Stuttering`（足踏み）です。これは「**この状態から先、何も起きないまま永遠に時間が過ぎる**」という意味です。依頼 1 は処理できる（alice の残高 40 ≥ 30）のに、銀行が何もしないので、依頼 1 は永遠に保留のままです。

なぜこんな振る舞いが許されるのでしょうか。Quint（とその元になった TLA+）では、**どの状態でも「何も変わらない」という足踏みのステップが許されています**。仕様は「起こりうること」を書くものであって、「必ず起こること」は書いていないからです。`step` が実行できることは、`step` が実行されることを意味しません。

::: info 足踏みが許されることの利点
足踏みが許されているおかげで、銀行の仕様を、他のシステム（たとえば決済ネットワーク）の仕様と組み合わせることができます。決済ネットワークが動いている間、銀行の状態は変わりません。銀行の仕様から見れば、それは足踏みです。足踏みが許されていなければ、「自分以外の何かが動く」ことを表せません。
:::

## 8.4 公平性：「できるなら、いつかはする」

現実の銀行には、「処理できる依頼があるなら、いつかは処理する」という前提があります。サーバーが止まらない限り、処理のループは回り続けるからです。これを仮定として書いたものが**公平性**です。

- `weakFair(A, vars)`（**弱公平性**）：A が**実行できる状態がずっと続く**なら、A はいつか実行される。
- `strongFair(A, vars)`（**強公平性**）：A が**何度でも繰り返し実行できる状態になる**なら（その間に実行できない時点が挟まっていても）、A はいつか実行される。

`vars` には、すべての状態変数をタプルで渡します（`(balances, status)`）。

`fairResolved` は「`step` について弱公平性が成り立つ**ならば**、`eventuallyResolved` が成り立つ」という性質です。公平性は、システムが守ってくれることではなく、**活性を示すために置く仮定**なので、`implies` の左側に書きます。

```text
$ quint verify transfer_queue.qnt --backend=tlc --temporal=fairResolved
...
Model checking completed. No error has been found.
55 states generated, 27 distinct states found, 0 states left on queue.

[ok] No violation found (724ms).
```

公平性を仮定すれば、どの依頼もいつか必ず処理されるか断られることが、到達できるすべての状態について確かめられました。

::: tip 公平性はできるだけ弱く
`weakFair(step, ...)` は「処理のループが止まらない」程度の弱い仮定です。強すぎる仮定（たとえば「客は必ず依頼を出す」「ネットワークは必ず届ける」）を置くと、現実には起きうる問題を仮定で消してしまいます。公平性の仮定は、**実装やインフラが本当に保証してくれること**だけに留めます。
:::

## 8.5 公平性でも救えないバグ

最初の設計では、「残高が足りない依頼は、断らずに保留にしておき、入金されたら処理する」という方針だったとします。`reject` のない仕様です。

```quint play:bank_model cmd="verify --backend=tlc --temporal=fairResolved" expect="fail"
module transfer_queue_stuck {
  import bank_model.*

  type ReqId = int
  type Status =
    | NotSubmitted
    | Pending
    | Done
    | Rejected

  pure val REQUESTS: ReqId -> Tx = Map(
    1 -> Transfer({ src: "alice", dst: "bob", amount: 30 }),
    2 -> Transfer({ src: "bob", dst: "carol", amount: 50 }),
    3 -> Withdraw({ account: "alice", amount: 60 }),
  )
  pure val IDS: Set[ReqId] = REQUESTS.keys()

  var balances: Balances
  var status: ReqId -> Status

  action init = all {
    balances' = Map("alice" -> 100, "bob" -> 0, "carol" -> 0),
    status' = IDS.mapBy(_ => NotSubmitted),
  }

  action submit(id: ReqId): bool = all {
    status.get(id) == NotSubmitted,
    status' = status.set(id, Pending),
    balances' = balances,
  }

  /// 残高が足りない依頼は、足りるようになるまで保留のまま
  action process(id: ReqId): bool = all {
    status.get(id) == Pending,
    canApply(balances, REQUESTS.get(id)),
    balances' = applyTx(balances, REQUESTS.get(id)),
    status' = status.set(id, Done),
  }

  action step = {
    nondet id = IDS.oneOf()
    any { submit(id), process(id) }
  }

  temporal eventuallyResolved =
    IDS.forall(id => (status.get(id) == Pending) leadsTo (status.get(id) != Pending))

  temporal fairResolved =
    weakFair(step, (balances, status)) implies eventuallyResolved
}
```

公平性を仮定しても、反例が出ます。

```text
State 5: <process(1) ...>
/\ balances = [alice |-> 70, bob |-> 30, carol |-> 0]
/\ status = << [Done |-> ...], [Pending |-> ...], [Pending |-> ...] >>

State 6: <process(3) ...>
/\ balances = [alice |-> 10, bob |-> 30, carol |-> 0]
/\ status = << [Done |-> ...], [Pending |-> ...], [Done |-> ...] >>

State 7: Stuttering
[violation] Found an issue (848ms).
```

依頼 2（bob から carol へ 50）は、bob の残高が 30 しかないので処理できません。この先、bob に入金する依頼はないので、**依頼 2 は永遠に処理できず、保留のまま**です。今度の足踏みは、公平性の仮定を満たしています。`step` は実行できない（どの依頼も処理も提出もできない）ので、弱公平性は何も要求しないからです。

これは公平性の問題ではなく、**設計の問題**です。「いつか入金されるはず」という期待は、仕様のどこにも保証されていません。依頼を永遠に保留にしないためには、断る（あるいは期限を設ける）仕組みが必要です（演習 8.2）。

---

<script setup>
const traceStutter = {
  title: '公平性がないと、銀行は何もしなくてよい',
  command: 'quint verify transfer_queue.qnt --backend=tlc --temporal=eventuallyResolved',
  steps: [
    {
      action: 'init',
      state: {
        balances: '[alice |-> 100, bob |-> 0, carol |-> 0]',
        status: '<< NotSubmitted, NotSubmitted, NotSubmitted >>',
      },
      note: '初期状態です（status の表示は読みやすく省略しています）。まだどの依頼も出ていません。',
    },
    {
      action: 'submit(1)',
      state: {
        balances: '[alice |-> 100, bob |-> 0, carol |-> 0]',
        status: '<< Pending, NotSubmitted, NotSubmitted >>',
      },
      note: '依頼 1（alice から bob へ 30）が出され、保留になりました。',
    },
    {
      action: 'submit(2)',
      state: {
        balances: '[alice |-> 100, bob |-> 0, carol |-> 0]',
        status: '<< Pending, Pending, NotSubmitted >>',
      },
      note: '依頼 2（bob から carol へ 50）が出されました。',
    },
    {
      action: 'reject(2)',
      state: {
        balances: '[alice |-> 100, bob |-> 0, carol |-> 0]',
        status: '<< Pending, Rejected, NotSubmitted >>',
      },
      note: 'bob の残高は 0 なので、依頼 2 は断られました。',
    },
    {
      action: 'submit(3)',
      state: {
        balances: '[alice |-> 100, bob |-> 0, carol |-> 0]',
        status: '<< Pending, Rejected, Pending >>',
      },
      note: '依頼 3（alice が 60 を引き出す）が出されました。',
    },
    {
      action: 'process(3)',
      state: {
        balances: '[alice |-> 40, bob |-> 0, carol |-> 0]',
        status: '<< Pending, Rejected, Done >>',
      },
      note: '依頼 3 が処理され、alice の残高は 40 になりました。依頼 1 は、まだ保留のままです。alice の残高 40 ≥ 30 なので、依頼 1 は処理できます。',
    },
    {
      action: 'Stuttering（足踏み）',
      state: {
        balances: '[alice |-> 40, bob |-> 0, carol |-> 0]',
        status: '<< Pending, Rejected, Done >>',
      },
      violated: ['eventuallyResolved'],
      note: 'この先、何も起きないまま永遠に時間が過ぎます。依頼 1 は処理できるのに、銀行は処理しません。仕様は「処理してよい」としか言っていないので、これも仕様が許す振る舞いです。',
    },
  ],
}

const ex8_1 = {
  title: '演習 8.1：公平性の仮定を書く',
  prompt: '送金のワーカー（第7章の 2 手順の送金）について、「送金を始めたら、いつか必ず送金先に入金される」を検査します。公平性の仮定を加えて、fairFinish が通るようにしてください。',
  prelude: 'bank_model',
  cmd: 'verify --backend=tlc --temporal=fairFinish',
  starterCode: `module ex8_1 {
  import bank_model.*

  type WorkerState =
    | Free
    | Moving({ src: Account, dst: Account, amount: int })

  var balances: Balances
  var worker: WorkerState

  action init = all {
    balances' = Map("alice" -> 2, "bob" -> 0, "carol" -> 0),
    worker' = Free,
  }

  action begin(src: Account, dst: Account, n: int): bool = all {
    worker == Free,
    canApply(balances, Transfer({ src: src, dst: dst, amount: n })),
    balances' = balances.debit(src, n),
    worker' = Moving({ src: src, dst: dst, amount: n }),
  }

  action finish: bool = match worker {
    | Moving(t) => all {
        balances' = balances.credit(t.dst, t.amount),
        worker' = Free,
      }
    | Free => all { false, balances' = balances, worker' = worker }
  }

  action step = {
    nondet src = ACCOUNTS.oneOf()
    nondet dst = ACCOUNTS.oneOf()
    nondet n = 1.to(2).oneOf()
    any { begin(src, dst, n), finish }
  }

  /// 送金中なら、いつか必ず送金中でなくなる
  temporal eventuallyFinish = (worker != Free) leadsTo (worker == Free)

  temporal fairFinish = eventuallyFinish // TODO: 公平性の仮定を加える
}`,
  hint: 'finish が実行できる状態（送金中）がずっと続くなら、finish はいつか実行される、という仮定です。weakFair(finish, (balances, worker)) implies eventuallyFinish と書きます。step 全体に weakFair を付けても通ります。',
  solutionCode: `module ex8_1_solution {
  import bank_model.*

  type WorkerState =
    | Free
    | Moving({ src: Account, dst: Account, amount: int })

  var balances: Balances
  var worker: WorkerState

  action init = all {
    balances' = Map("alice" -> 2, "bob" -> 0, "carol" -> 0),
    worker' = Free,
  }

  action begin(src: Account, dst: Account, n: int): bool = all {
    worker == Free,
    canApply(balances, Transfer({ src: src, dst: dst, amount: n })),
    balances' = balances.debit(src, n),
    worker' = Moving({ src: src, dst: dst, amount: n }),
  }

  action finish: bool = match worker {
    | Moving(t) => all {
        balances' = balances.credit(t.dst, t.amount),
        worker' = Free,
      }
    | Free => all { false, balances' = balances, worker' = worker }
  }

  action step = {
    nondet src = ACCOUNTS.oneOf()
    nondet dst = ACCOUNTS.oneOf()
    nondet n = 1.to(2).oneOf()
    any { begin(src, dst, n), finish }
  }

  /// 送金中なら、いつか必ず送金中でなくなる
  temporal eventuallyFinish = (worker != Free) leadsTo (worker == Free)

  temporal fairFinish = weakFair(finish, (balances, worker)) implies eventuallyFinish
}`,
  solutionNote: '公平性を finish だけに付けると、「入金の処理が止まらない」という最小限の仮定で済みます。客が送金を始めること（begin）には公平性を仮定していない点に注目してください。客が何もしなくても、この性質は成り立ちます。',
}

const ex8_2 = {
  title: '演習 8.2：処理できない依頼を断る',
  prompt: '8.5 節の transfer_queue_stuck に、残高不足で処理できない依頼を断る reject アクションを加えて、fairResolved が通るようにしてください。',
  prelude: 'bank_model',
  cmd: 'verify --backend=tlc --temporal=fairResolved',
  starterCode: `module ex8_2 {
  import bank_model.*

  type ReqId = int
  type Status =
    | NotSubmitted
    | Pending
    | Done
    | Rejected

  pure val REQUESTS: ReqId -> Tx = Map(
    1 -> Transfer({ src: "alice", dst: "bob", amount: 30 }),
    2 -> Transfer({ src: "bob", dst: "carol", amount: 50 }),
    3 -> Withdraw({ account: "alice", amount: 60 }),
  )
  pure val IDS: Set[ReqId] = REQUESTS.keys()

  var balances: Balances
  var status: ReqId -> Status

  action init = all {
    balances' = Map("alice" -> 100, "bob" -> 0, "carol" -> 0),
    status' = IDS.mapBy(_ => NotSubmitted),
  }

  action submit(id: ReqId): bool = all {
    status.get(id) == NotSubmitted,
    status' = status.set(id, Pending),
    balances' = balances,
  }

  action process(id: ReqId): bool = all {
    status.get(id) == Pending,
    canApply(balances, REQUESTS.get(id)),
    balances' = applyTx(balances, REQUESTS.get(id)),
    status' = status.set(id, Done),
  }

  // TODO: 処理できない依頼を断る reject アクションを書き、step に加える

  action step = {
    nondet id = IDS.oneOf()
    any { submit(id), process(id) }
  }

  temporal eventuallyResolved =
    IDS.forall(id => (status.get(id) == Pending) leadsTo (status.get(id) != Pending))

  temporal fairResolved =
    weakFair(step, (balances, status)) implies eventuallyResolved
}`,
  hint: 'reject のガードは status.get(id) == Pending と not(canApply(balances, REQUESTS.get(id)))、更新は status\' = status.set(id, Rejected) と balances\' = balances です。8.1 節の transfer_queue と同じ形になります。',
  solutionCode: `module ex8_2_solution {
  import bank_model.*

  type ReqId = int
  type Status =
    | NotSubmitted
    | Pending
    | Done
    | Rejected

  pure val REQUESTS: ReqId -> Tx = Map(
    1 -> Transfer({ src: "alice", dst: "bob", amount: 30 }),
    2 -> Transfer({ src: "bob", dst: "carol", amount: 50 }),
    3 -> Withdraw({ account: "alice", amount: 60 }),
  )
  pure val IDS: Set[ReqId] = REQUESTS.keys()

  var balances: Balances
  var status: ReqId -> Status

  action init = all {
    balances' = Map("alice" -> 100, "bob" -> 0, "carol" -> 0),
    status' = IDS.mapBy(_ => NotSubmitted),
  }

  action submit(id: ReqId): bool = all {
    status.get(id) == NotSubmitted,
    status' = status.set(id, Pending),
    balances' = balances,
  }

  action process(id: ReqId): bool = all {
    status.get(id) == Pending,
    canApply(balances, REQUESTS.get(id)),
    balances' = applyTx(balances, REQUESTS.get(id)),
    status' = status.set(id, Done),
  }

  action reject(id: ReqId): bool = all {
    status.get(id) == Pending,
    not(canApply(balances, REQUESTS.get(id))),
    balances' = balances,
    status' = status.set(id, Rejected),
  }

  action step = {
    nondet id = IDS.oneOf()
    any { submit(id), process(id), reject(id) }
  }

  temporal eventuallyResolved =
    IDS.forall(id => (status.get(id) == Pending) leadsTo (status.get(id) != Pending))

  temporal fairResolved =
    weakFair(step, (balances, status)) implies eventuallyResolved
}`,
  solutionNote: '「残高が足りなければ断る」は、処理できる依頼と処理できない依頼のどちらに対しても、必ず実行できるアクションがある、という形を作ります。こうすると、弱公平性の仮定だけで「いつか必ず決着する」が言えます。第10章の二相コミットでも、「必ず決着する」ために同じ考え方を使います。',
}
</script>

## 章末ハンズオン演習

<ExerciseBox v-bind="ex8_1" />

<ExerciseBox v-bind="ex8_2" />

---

## まとめ

- 活性（良いことはいつか必ず起きる）は、状態の列全体についての性質で、`temporal` と時相演算子（`always` / `eventually` / `leadsTo`）で書く。検査には `--backend=tlc` を使う。
- 仕様はどの状態でも足踏み（何も変わらないステップ）を許す。そのため、公平性を仮定しないと、活性はたいてい足踏みの反例で破れる。
- 公平性（`weakFair` / `strongFair`）は「できるなら、いつかはする」という仮定で、`implies` の左側に書く。実装やインフラが本当に保証することだけを仮定する。
- 公平性を仮定しても破れる活性は、設計の問題を示している。

次の [第9章：テストとトレースで実装とつなぐ](/chapters/09-testing) では、仕様の正しさを、実装（TypeScript のコード）の正しさにつなげる方法を学びます。
