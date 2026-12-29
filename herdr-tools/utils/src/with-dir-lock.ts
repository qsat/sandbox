import { mkdir, rm, stat } from "node:fs/promises";
import { dirname } from "node:path";

/** 別のプロセスと重ならないように fn を動かす（mkdir を鍵にする）。鍵を持ったまま落ちたプロセスの鍵は staleMs で捨てる */
export async function withDirLock<T>(path: string, fn: () => Promise<T>, staleMs = 3000): Promise<T> {
  await mkdir(dirname(path), { recursive: true });
  for (;;) {
    try {
      await mkdir(path);
      break;
    } catch (e) {
      if ((e as { code?: string }).code !== "EEXIST") throw e;
      const since = await stat(path).then((s) => s.mtimeMs, () => undefined);
      if (since !== undefined && Date.now() - since > staleMs) await rm(path, { recursive: true, force: true });
      else await Bun.sleep(10);
    }
  }
  try {
    return await fn();
  } finally {
    await rm(path, { recursive: true, force: true });
  }
}
