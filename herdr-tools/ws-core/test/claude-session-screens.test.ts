import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ClaudeSessionScreens } from "../src";

const home = mkdtempSync(join(tmpdir(), "ws-screens-"));
const dir = join(home, ".claude/sessions");
mkdirSync(dir, { recursive: true });
const write = (process: { pid: number }) => writeFileSync(join(dir, `${process.pid}.json`), JSON.stringify(process));
write({ pid: 1, sessionId: "plain", kind: "interactive" } as { pid: number });
write({ pid: 2, sessionId: "before", kind: "interactive", parkedJobId: "job1" } as { pid: number });
write({ pid: 3, sessionId: "shown", kind: "bg", jobId: "job1" } as { pid: number });
write({ pid: 4, sessionId: "detached", kind: "bg", jobId: "job2" } as { pid: number });
writeFileSync(join(dir, "5.json"), "{ 書きかけ");
writeFileSync(join(dir, "3.abc.key"), "読まない");

describe("会話を表示している端末", () => {
  const screens = new ClaudeSessionScreens(home);
  test.each([
    ["ふつうの会話は、その端末", "plain", {}, "current"],
    ["バックグラウンドの会話は、代わりに表示している端末のプロセス", "shown", {}, 2],
    ["バックグラウンドの会話に替わっている間、元の会話はどこにも出ていない", "before", {}, "hidden"],
    ["どの端末も開いていないバックグラウンドの会話", "detached", {}, "hidden"],
    ["記録がまだ無い会話は、その端末", "new", {}, "current"],
    ["記録がまだ無いバックグラウンドの会話は、ジョブから探す", "new", { CLAUDE_JOB_DIR: "/h/.claude/jobs/job1" }, 2],
    ["ジョブの中から起動したふつうの会話は、その端末", "plain", { CLAUDE_JOB_DIR: "/h/.claude/jobs/job1" }, "current"],
  ] as const)("%s", async (_, sessionId, env, expected) => expect(await screens.screenOf(sessionId, env)).toBe(expected));
  test("記録のフォルダーが無ければ、その端末", async () => expect(await new ClaudeSessionScreens("/none").screenOf("plain", {})).toBe("current"));
});
