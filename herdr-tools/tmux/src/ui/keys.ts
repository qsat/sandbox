export function splitKeys(input: string) {
  return input.match(/\x1b\[[0-9;?]*[A-Za-z~]|\x1bO[A-Za-z]|[\s\S]/gu) ?? [];
}

const ESC = "\x1b";

/** どのモードでも同じ意味のキー。C-j は \n、Enter は \r で届くので区別できる */
const COMMON: Record<string, Action> = {
  [`${ESC}[A`]: "up",
  [`${ESC}OA`]: "up",
  "\x0b": "up", // C-k
  "\x10": "up", // C-p
  [`${ESC}[B`]: "down",
  [`${ESC}OB`]: "down",
  "\n": "down", // C-j
  "\x0e": "down", // C-n
  "\t": "nextWaiting",
  [`${ESC}[Z`]: "prevWaiting",
  "\r": "go",
  "\x03": "quit",
  [`${ESC}[I`]: "focusIn",
  [`${ESC}[O`]: "focusOut",
  [ESC]: "escape",
};

const LIST: Record<string, Action> = {
  k: "up",
  j: "down",
  h: "prevInRow",
  l: "nextInRow",
  [`${ESC}[D`]: "prevInRow",
  [`${ESC}OD`]: "prevInRow",
  [`${ESC}[C`]: "nextInRow",
  [`${ESC}OC`]: "nextInRow",
  K: "prevWorkspace",
  J: "nextWorkspace",
  g: "first",
  G: "last",
  "\x04": "pageDown", // C-d
  "\x15": "pageUp", // C-u
  "/": "filter",
  "+": "add",
  n: "new",
  R: "resume",
  s: "stop",
  x: "closeSession",
  a: "toggleAll",
  p: "toggleExpanded",
  P: "togglePullRequests",
  w: "prWorktree",
  d: "toggleChanges",
  o: "openDiff",
  b: "browse",
  r: "reload",
  "?": "help",
  q: "quit",
};

const FILTER: Record<string, Action> = {
  "\x7f": "eraseChar",
  "\b": "eraseChar",
  "\x15": "eraseAll", // C-u
  "\x17": "eraseWord", // C-w
};

export type Action =
  | "up" | "down" | "first" | "last" | "pageUp" | "pageDown"
  | "prevInRow" | "nextInRow"
  | "nextWorkspace" | "prevWorkspace" | "nextWaiting" | "prevWaiting"
  | "go" | "new" | "resume" | "stop" | "closeSession" | "toggleAll" | "toggleExpanded" | "togglePullRequests" | "prWorktree" | "toggleChanges" | "openDiff" | "browse" | "reload"
  | "filter" | "add" | "eraseChar" | "eraseWord" | "eraseAll"
  | "help" | "escape" | "quit" | "focusIn" | "focusOut";

export function actionOf(key: string, filtering: boolean): Action | undefined {
  return COMMON[key] ?? (filtering ? FILTER : LIST)[key];
}

/** 絞り込みの文字として入れてよいか（制御文字と、割り当ての無いエスケープ列は入れない） */
export function isPrintable(key: string) {
  return !/[\x00-\x1f\x7f]/.test(key);
}
