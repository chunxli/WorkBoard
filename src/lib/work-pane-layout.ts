export const WORK_PANE_WIDTHS_KEY = "workboard.work-pane-widths";
export const WORK_PANE_COLLAPSED_KEY = "workboard.work-pane-collapsed";

export const workPaneCssProperties = {
  left: "--work-sidebar-width",
  right: "--work-files-width",
} as const;

export const workPaneLimits = {
  left: { min: 112, max: 352, initial: 128 },
  right: { min: 176, max: 464, initial: 240 },
} as const;

export type WorkPane = keyof typeof workPaneLimits;
export type WorkPaneWidths = Record<WorkPane, number>;
export type WorkPaneCollapsed = Record<WorkPane, boolean>;

export const defaultWorkPaneWidths: WorkPaneWidths = {
  left: workPaneLimits.left.initial,
  right: workPaneLimits.right.initial,
};

export const defaultWorkPaneCollapsed: WorkPaneCollapsed = {
  left: false,
  right: false,
};

export function applyWorkPaneCollapsed(
  root: Pick<HTMLElement, "dataset">,
  collapsed: WorkPaneCollapsed,
) {
  if (collapsed.left) root.dataset.workLeftCollapsed = "true";
  else delete root.dataset.workLeftCollapsed;
  if (collapsed.right) root.dataset.workRightCollapsed = "true";
  else delete root.dataset.workRightCollapsed;
}

export const WORK_PANE_COLLAPSED_INITIALIZER = `(() => {
  try {
    const stored = localStorage.getItem(${JSON.stringify(WORK_PANE_COLLAPSED_KEY)});
    if (stored === null) return;
    const value = JSON.parse(stored);
    if (!value || typeof value !== "object" || typeof value.left !== "boolean" || typeof value.right !== "boolean") {
      throw new Error("Invalid saved Work pane collapsed state.");
    }
    if (value.left) document.documentElement.dataset.workLeftCollapsed = "true";
    if (value.right) document.documentElement.dataset.workRightCollapsed = "true";
  } catch (error) {
    console.warn("[Work Board] Could not restore collapsed Work panels before paint.", error);
  }
})();`;

export function readWorkPaneCollapsed(stored: string | null): WorkPaneCollapsed {
  if (stored === null) return { ...defaultWorkPaneCollapsed };
  const value: unknown = JSON.parse(stored);
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      typeof (value as Record<string, unknown>).left !== "boolean" ||
      typeof (value as Record<string, unknown>).right !== "boolean") {
    throw new Error("Invalid saved Work pane collapsed state.");
  }
  return {
    left: (value as { left: boolean }).left,
    right: (value as { right: boolean }).right,
  };
}

function clampWorkPaneWidth(side: WorkPane, width: number): number {
  const { min, max } = workPaneLimits[side];
  return Math.round(Math.max(min, Math.min(max, width)));
}

export function movedWorkPaneWidth(side: WorkPane, start: number, xDelta: number): number {
  return clampWorkPaneWidth(side, start + (side === "left" ? xDelta : -xDelta));
}

export function keyboardWorkPaneWidth(side: WorkPane, width: number, key: string): number | null {
  switch (key) {
    case "ArrowLeft": return movedWorkPaneWidth(side, width, -16);
    case "ArrowRight": return movedWorkPaneWidth(side, width, 16);
    case "Home": return workPaneLimits[side].min;
    case "End": return workPaneLimits[side].max;
    default: return null;
  }
}

export function readWorkPaneWidths(stored: string | null): WorkPaneWidths {
  if (stored === null) return { ...defaultWorkPaneWidths };
  const value: unknown = JSON.parse(stored);
  if (!value || typeof value !== "object" || !("left" in value) || !("right" in value) ||
      typeof value.left !== "number" || !Number.isFinite(value.left) ||
      typeof value.right !== "number" || !Number.isFinite(value.right)) {
    throw new Error("Invalid saved Work pane widths.");
  }
  return { left: clampWorkPaneWidth("left", value.left), right: clampWorkPaneWidth("right", value.right) };
}

// Runs in the document head, before the grid can paint at its fallback widths.
export const WORK_PANE_WIDTHS_INITIALIZER = `(() => {
  try {
    const stored = localStorage.getItem(${JSON.stringify(WORK_PANE_WIDTHS_KEY)});
    if (stored === null) return;
    const widths = JSON.parse(stored);
    if (!Number.isFinite(widths?.left) || !Number.isFinite(widths?.right)) {
      throw new Error("Invalid saved Work pane widths.");
    }
    const limits = ${JSON.stringify(workPaneLimits)};
    const properties = ${JSON.stringify(workPaneCssProperties)};
    for (const side of ["left", "right"]) {
      const { min, max } = limits[side];
      const width = Math.round(Math.max(min, Math.min(max, widths[side])));
      document.documentElement.style.setProperty(properties[side], width + "px");
    }
  } catch (error) {
    console.warn("[Work Board] Could not restore Work pane widths before paint.", error);
  }
})();`;

export const PAIRED_SESSION_SPLIT_KEY = "workboard.paired-session-split";
export const pairedSessionSplitLimits = { min: 35, max: 65, initial: 50 } as const;
export const pairedSessionSplitCssProperties = {
  cli: "--work-paired-cli-share",
  caseIq: "--work-paired-caseiq-share",
} as const;

function clampPairedSessionSplit(value: number): number {
  return Math.round(Math.max(pairedSessionSplitLimits.min, Math.min(pairedSessionSplitLimits.max, value)));
}

export function movedPairedSessionSplit(start: number, deltaX: number, availableWidth: number): number {
  return clampPairedSessionSplit(availableWidth > 0 ? start + 100 * deltaX / availableWidth : start);
}

export function measuredPairedSessionSplit(cliWidth: number, availableWidth: number): number {
  return availableWidth > 0 ? clampPairedSessionSplit(100 * cliWidth / availableWidth) : pairedSessionSplitLimits.initial;
}

export function keyboardPairedSessionSplit(value: number, key: string): number | null {
  switch (key) {
    case "ArrowLeft": return clampPairedSessionSplit(value - 2);
    case "ArrowRight": return clampPairedSessionSplit(value + 2);
    case "Home": return pairedSessionSplitLimits.min;
    case "End": return pairedSessionSplitLimits.max;
    case "Enter": return pairedSessionSplitLimits.initial;
    default: return null;
  }
}

export function readPairedSessionSplit(stored: string | null): number {
  if (stored === null) return pairedSessionSplitLimits.initial;
  const value: unknown = JSON.parse(stored);
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error("Invalid saved paired Session split.");
  return clampPairedSessionSplit(value);
}

export function applyPairedSessionSplit(style: Pick<CSSStyleDeclaration, "setProperty" | "removeProperty">, value: number | null) {
  const { cli, caseIq } = pairedSessionSplitCssProperties;
  if (value === null) {
    style.removeProperty(cli);
    style.removeProperty(caseIq);
    return;
  }
  style.setProperty(cli, `${value}fr`);
  style.setProperty(caseIq, `${100 - value}fr`);
}

export const PAIRED_SESSION_SPLIT_INITIALIZER = `(() => {
  try {
    const stored = localStorage.getItem(${JSON.stringify(PAIRED_SESSION_SPLIT_KEY)});
    if (stored === null) return;
    const value = JSON.parse(stored);
    if (!Number.isFinite(value)) throw new Error("Invalid saved paired Session split.");
    const { min, max } = ${JSON.stringify(pairedSessionSplitLimits)};
    const ratio = Math.round(Math.max(min, Math.min(max, value)));
    const { cli, caseIq } = ${JSON.stringify(pairedSessionSplitCssProperties)};
    document.documentElement.style.setProperty(cli, ratio + "fr");
    document.documentElement.style.setProperty(caseIq, (100 - ratio) + "fr");
  } catch (error) {
    console.warn("[Work Board] Could not restore the paired Session split before paint.", error);
  }
})();`;

export const MULTI_SESSION_LANE_WIDTHS_KEY = "workboard.multi-session-lane-widths";
export const multiSessionLaneWidthLimits = { min: 260, max: 1100, initial: 460 } as const;

export function clampMultiSessionLaneWidth(width: number): number {
  const { min, max } = multiSessionLaneWidthLimits;
  return Math.round(Math.max(min, Math.min(max, width)));
}

export function movedMultiSessionLaneWidth(start: number, deltaX: number): number {
  return clampMultiSessionLaneWidth(start + deltaX);
}

export function keyboardMultiSessionLaneWidth(width: number, key: string): number | null {
  switch (key) {
    case "ArrowLeft": return clampMultiSessionLaneWidth(width - 24);
    case "ArrowRight": return clampMultiSessionLaneWidth(width + 24);
    case "Home": return multiSessionLaneWidthLimits.min;
    case "End": return multiSessionLaneWidthLimits.max;
    case "Enter": return multiSessionLaneWidthLimits.initial;
    default: return null;
  }
}

export function readMultiSessionLaneWidths(stored: string | null): Record<string, number> {
  if (stored === null) return {};
  const value: unknown = JSON.parse(stored);
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Invalid saved multi-session lane widths.");
  }
  const widths: Record<string, number> = {};
  for (const [key, raw] of Object.entries(value)) {
    if (!key || key.length > 64 || typeof raw !== "number" || !Number.isFinite(raw)) {
      throw new Error("Invalid saved multi-session lane widths.");
    }
    widths[key] = clampMultiSessionLaneWidth(raw);
    if (Object.keys(widths).length >= 16) break;
  }
  return widths;
}
