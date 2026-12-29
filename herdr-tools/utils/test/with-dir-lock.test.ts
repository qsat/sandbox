import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withDirLock } from "../src/with-dir-lock";

const path = () => join(mkdtempSync(join(tmpdir(), "lock-")), "a.lock");

test("重ならずに 1 つずつ動き、失敗しても鍵を返す", async () => {
  const lock = path();
  let running = 0;
  const work = () => withDirLock(lock, async () => {
    expect(++running).toBe(1);
    await Bun.sleep(5);
    running--;
  });
  await Promise.all([work(), work(), work()]);
  await expect(withDirLock(lock, () => Promise.reject(new Error("x")))).rejects.toThrow("x");
  await work();
});

test("残された鍵は、時間が経てば捨てる", async () => {
  const lock = path();
  mkdirSync(lock);
  expect(await withDirLock(lock, async () => 1, 30)).toBe(1);
});
