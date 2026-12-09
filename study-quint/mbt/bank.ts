// 銀行の「実装」（第9章のモデルベーステストの対象）。
// 仕様（bank_mbt.qnt）とは別の人が、別の言語で書いた、という想定のコードです。
// わざとバグが 1 つ入っています。replay.ts で仕様のトレースを再生すると見つかります。

export type Account = string

export class InsufficientFunds extends Error {}
export class InvalidRequest extends Error {}

export class Bank {
  readonly balances = new Map<Account, number>()

  constructor(accounts: Account[]) {
    for (const a of accounts) this.balances.set(a, 0)
  }

  deposit(account: Account, amount: number): void {
    if (amount <= 0) throw new InvalidRequest('amount must be positive')
    this.balances.set(account, this.balanceOf(account) + amount)
  }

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

  balanceOf(account: Account): number {
    const b = this.balances.get(account)
    if (b === undefined) throw new InvalidRequest(`unknown account: ${account}`)
    return b
  }
}
