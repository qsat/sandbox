import { readdir, readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import type { SessionScreens } from "./ports";

interface ClaudeProcess {
  pid: number;
  sessionId: string;
  kind?: string;
  jobId?: string;
  /** この端末が代わりに表示している、バックグラウンドの会話 */
  parkedJobId?: string;
}

/** 動いている Claude Code が自分の状態を書くファイル（~/.claude/sessions/<pid>.json）から、会話を表示している端末を探す */
export class ClaudeSessionScreens implements SessionScreens {
  constructor(private readonly home: string) {}

  async screenOf(sessionId: string, env: Record<string, string | undefined>) {
    const processes = await this.processes();
    const own = processes.find((p) => p.sessionId === sessionId);
    if (own?.parkedJobId) return "hidden";
    // 起動の直後は、まだファイルが無いことがある
    const jobId = own ? own.kind === "bg" && own.jobId : env.CLAUDE_JOB_DIR && basename(env.CLAUDE_JOB_DIR);
    if (!jobId) return "current";
    return processes.find((p) => p.parkedJobId === jobId)?.pid ?? "hidden";
  }

  private async processes() {
    const dir = join(this.home, ".claude/sessions");
    const names = await readdir(dir).catch(() => []);
    const read = await Promise.all(
      names
        .filter((name) => /^\d+\.json$/.test(name))
        .map((name) =>
          readFile(join(dir, name), "utf8")
            .then((text): ClaudeProcess => JSON.parse(text))
            .catch(() => undefined),
        ),
    );
    return read.filter((p) => typeof p?.pid === "number").map((p) => p!);
  }
}
