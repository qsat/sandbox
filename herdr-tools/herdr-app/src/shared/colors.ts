import { BOARD_COLORS } from "@herdr-tools/utils/board-colors";
import type { Color } from "gpui-kit";

/** 2 つの mod（agent-board と commit-history）で同じ色にする */
export const REPOSITORY_COLOR: Color = BOARD_COLORS.repository;
export const BRANCH_COLOR: Color = BOARD_COLORS.branch;
export const SELECTED_BG: Color = BOARD_COLORS.selectedBg;
