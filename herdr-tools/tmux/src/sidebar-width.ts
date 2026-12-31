import { readFileSync } from "node:fs";
import { MIN_SIDEBAR_WIDTH, SIDEBAR_WIDTH } from "./plans/sidebar";

/** 前に手で変えた幅。無い・読めないときは既定の幅。狭すぎると一覧が見えないので、下限までは広げる */
export function readSidebarWidth(file: string) {
  try {
    const v = JSON.parse(readFileSync(file, "utf8"));
    return Number.isInteger(v) ? Math.max(MIN_SIDEBAR_WIDTH, v) : SIDEBAR_WIDTH;
  } catch {
    return SIDEBAR_WIDTH;
  }
}
