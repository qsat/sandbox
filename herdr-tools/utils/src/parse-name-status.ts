export interface NameStatusEntry {
  status: string;
  path: string;
  oldPath?: string;
}

/** `git show --name-status -z` を読む。名前の変更・コピーは「R100 NUL 旧 NUL 新 NUL」 */
export function parseNameStatus(stdout: string): NameStatusEntry[] {
  const statusLetter = (code: string) => (code[0] === "C" ? "R" : code[0] === "T" ? "M" : code[0]!);
  const tokens = stdout.split("\0");
  const out: NameStatusEntry[] = [];
  for (let i = 0; i < tokens.length; ) {
    const code = tokens[i];
    if (!code) break;
    if (code[0] === "R" || code[0] === "C") {
      out.push({ status: statusLetter(code), oldPath: tokens[i + 1] ?? "", path: tokens[i + 2] ?? "" });
      i += 3;
    } else {
      out.push({ status: statusLetter(code), path: tokens[i + 1] ?? "" });
      i += 2;
    }
  }
  return out;
}
