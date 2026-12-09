// bank.ts のバグを直した実装（演習 9.2 の解答例）。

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
    if (src === dst) throw new InvalidRequest('cannot transfer to the same account')
    if (this.balanceOf(src) < amount) throw new InsufficientFunds(src)
    this.balances.set(src, this.balanceOf(src) - amount)
    this.balances.set(dst, this.balanceOf(dst) + amount)
  }

  balanceOf(account: Account): number {
    const b = this.balances.get(account)
    if (b === undefined) throw new InvalidRequest(`unknown account: ${account}`)
    return b
  }
}
