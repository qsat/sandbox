/** 一覧の色のうち、テーマに無く自分で決めたもの。Herdr app の mod（agent-board など）と tmux のサイドバーで同じ色にする */
export const BOARD_COLORS = {
  repository: "#c4a3ff",
  branch: "#5eead4cc",
  selectedBg: "#e6ff0033",
  repositoryHeaderBg: "#b48cff26",
  currentPaneBg: "#2dd4bf33",
  /** 見ていない間に終わったエージェント。テーマの done は青で、紫の中で浮くので、紫にそろえる */
  done: "#c4a3ff",
  /** done の印は、薄くしてほかの状態より目立たせない */
  doneOpacity: 0.3,
} as const;
