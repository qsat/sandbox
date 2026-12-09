# はじめに：教材の進め方と quint コマンドの使い方

この教材は、**手を動かしながら読むハンズオン形式**で進めます。各章のコードを手元に保存し、`quint` コマンドで型検査・テスト・シミュレーション・モデル検査を実行しながら読んでください。

## Quint のインストール

Quint は npm で配られています。Node.js 18 以上があれば、次の 1 行で入ります。

```bash
npm i -g @informalsystems/quint
quint --version   # 0.35.0 以降なら、この教材のコードがそのまま動きます
```

- **第6章以降のモデル検査（`quint verify`）には Java 17 以上が必要**です。初めて `quint verify` を実行したときに、モデル検査器（Apalache や TLC）が自動でダウンロードされます。
- `quint run` や `quint test` も、初回に評価器（Rust 製）を自動でダウンロードします。社内ネットワークなどでダウンロードできないときは、`--backend=typescript` を付けると、ダウンロードなしで TypeScript 製の評価器を使えます（少し遅くなりますが、結果の見方は同じです）。
- エディタは **VS Code + 拡張機能「Quint」**（`informal.quint-vscode`）がおすすめです。型エラーがその場で表示され、定義へのジャンプや型の表示もできます。

## コードブロックの使い方

教材中のコードブロックには、次のようなツールバーとコマンドが付いています。

```quint play cmd="test"
module hello {
  pure val greeting = "Hello, Quint!"

  run greetingTest = assert(greeting == "Hello, Quint!")
}
```

1. 右上の **「⬇ hello.qnt」** を押してファイルを保存します。
2. ファイルを保存したフォルダで、下に書かれたコマンド（`quint test hello.qnt`）を実行します。
3. 右端の印が結果の予想です。**✔ 問題なし** は検査が通ること、**✖ 反例・失敗が出る** は Quint がバグ（反例）を見つけることを表します。わざとバグのある仕様を書いて、Quint に見つけさせる場面がたくさん出てきます。

::: tip ファイル名はモジュール名と同じ
Quint は、ファイル名からメインのモジュールを決めます。ダウンロードされるファイルの名前は、コードの最後のモジュール名（上の例なら `hello`）にそろえてあるので、コマンドをそのまま打てば動きます。自分でファイルを作るときも、ファイル名とモジュール名をそろえておくと `--main` オプションを書かずに済みます。
:::

::: tip 「前提定義（bank_model）自動付与」について
第4章以降は、第2章で作る銀行のドメインモデル `bank_model` を使います。本文では見やすさのために本題のモジュールだけを表示していますが、**ダウンロードしたファイルには `bank_model` のモジュールが先頭に自動で付いている**ので、どの章のコードも単体で動きます。
:::

## REPL の使い方

`quint` とだけ打つと REPL（対話環境）が起動します。本文の REPL の例は、`>>>` の後ろを 1 行ずつ入力すると、次の行と同じ出力が得られます。

```quint repl
>>> Set(1, 2, 3).map(x => x * 10)
Set(10, 20, 30)
```

ファイルの定義を読み込むときは `quint -r ファイル名.qnt::モジュール名` と打ちます。`.exit` で終了します。

## 結果の読み方

| コマンド | 何をするか | 問題がないとき | 問題があるとき |
| :--- | :--- | :--- | :--- |
| `quint typecheck` | 構文・型・エフェクトを検査する | 何も表示されない | `Error [QNT...]` |
| `quint test` | 名前が `Test` で終わる `run` を実行する | `N passing` | `N failed` |
| `quint run` | ランダムに動かして不変条件を確かめる（第5章） | `[ok] No violation found` | `[violation] Found an issue` と反例トレース |
| `quint verify` | モデル検査で網羅的に確かめる（第6章） | `[ok] No violation found` | `[violation] Found an issue` と反例トレース |

`quint run` はランダムな探索なので、実行のたびに違う反例が出ることがあります。出力の最後に表示される `--seed=0x...` を付けて実行し直すと、同じ結果を再現できます。

## 演習問題の進め方（`// TODO` を書き換える）

各章末のハンズオン演習には、`// TODO` の印が付いた雛形が入っています。雛形は**型検査は通りますが、確かめるコマンドは失敗する**ように作ってあります（Lean の `sorry` のようなものです）。

1. 演習ボックス右上の **「⬇ ex2_1.qnt」** で雛形を保存する。
2. `// TODO` の箇所を、自分の実装や仕様に書き換える。
3. ボックスに書かれたコマンドを実行し、`[ok]` や `passing` になればクリア！
4. 詰まったときは「💡 ヒントを見る」や「✅ 解答例を見る」を開いて確認する。

## トレースのステップ解説の見方

第5章以降では、Quint が見つけた反例トレース（不変条件が破れるまでの状態の列）を、次のような部品で 1 状態ずつ表示します。

<TraceStep v-bind="sampleTrace" />

- 上の並びが状態の列です。押すとその状態に移ります。赤い枠は不変条件が破れた状態です。
- 表は各変数の値で、**直前の状態から変わった変数は黄色**で示されます。
- 反例を読むコツは、「どのアクションで、どの変数が、どう変わったか」を 1 ステップずつ追うことです。

<script setup>
const sampleTrace = {
  title: '例：預け入れたあと、残高より多く引き出す',
  command: 'quint run bank.qnt',
  steps: [
    {
      action: 'init',
      state: { balances: 'Map("alice" -> 0, "bob" -> 0)' },
      note: '初期状態。全員の残高は 0 です。',
    },
    {
      action: 'deposit("alice", 30)',
      state: { balances: 'Map("alice" -> 30, "bob" -> 0)' },
      note: 'alice が 30 を預け入れました。balances が変わったので黄色になっています。',
    },
    {
      action: 'withdraw("alice", 50)',
      state: { balances: 'Map("alice" -> -20, "bob" -> 0)' },
      violated: ['noNegative'],
      note: '残高 30 の口座から 50 を引き出せてしまい、残高が -20 になりました。「残高は 0 以上」という不変条件 noNegative が破れています。',
    },
  ],
}
</script>

## TypeScript / Java との対応表

| やりたいこと | TypeScript | Quint |
| :--- | :--- | :--- |
| 定数 | `const x = 1` | `pure val x = 1` |
| 関数 | `const f = (x: number) => x + 1` | `pure def f(x: int): int = x + 1` |
| ラムダ | `x => x + 1` | `x => x + 1` |
| 条件式 | `c ? a : b` | `if (c) a else b` |
| 論理演算 | `&&` / `\|\|` / `!` | `and` / `or` / `not` |
| レコード | `{ name: "alice", balance: 10 }` | `{ name: "alice", balance: 10 }` |
| 判別共用体 | `type Tx = { kind: "deposit"; amount: number } \| ...` | `type Tx = Deposit(int) \| ...` |
| 配列の `reduce` | `xs.reduce((acc, x) => acc + x, 0)` | `xs.foldl(0, (acc, x) => acc + x)` |
| `Map` / `Set` | `new Map([["a", 1]])` / `new Set([1, 2])` | `Map("a" -> 1)` / `Set(1, 2)` |
| 状態の更新 | `state = reducer(state, action)` | `balances' = ...`（第4章） |

準備ができたら、[第1章：Quint の基本と型システム](/chapters/01-basics) へ進みましょう！
