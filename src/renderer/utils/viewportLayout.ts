// Pure geometric layout, magnetic edge-snapping, and interactive container molding engine
// for NavEasy multi-viewport workspaces (zero DOM / Electron dependencies so Vitest tests cleanly).

export interface Point {
  x: number;
  y: number;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LayoutBox extends Rect {
  id: string;
}

export type SnapGuideOrientation = 'vertical' | 'horizontal';

export interface SnapGuide {
  orientation: SnapGuideOrientation;
  /** X coordinate (if vertical) or Y coordinate (if horizontal) in stage px */
  pos: number;
  /** Starting coordinate on perpendicular axis */
  start: number;
  /** Ending coordinate on perpendicular axis */
  end: number;
  kind: 'dock' | 'align';
}

export type DockSide = 'left' | 'right' | 'top' | 'bottom';

export interface DockRelation {
  targetId: string;
  side: DockSide;
}

export interface SnapMoveResult {
  x: number;
  y: number;
  guides: SnapGuide[];
  dockedTo: DockRelation | null;
}

export interface SnapResizeResult {
  width: number;
  height: number;
  guides: SnapGuide[];
}

export type QuickArrangePreset = 'row' | 'column' | 'grid';

export const STAGE_PAD = 12;
export const DOCK_GAP = 8;
export const ROW_GAP = 12;
export const SNAP_THRESHOLD = 18;
export const MIN_VIEWPORT_LOGICAL_SIZE = 240;
export const MAX_VIEWPORT_LOGICAL_SIZE = 3840;

/**
 * Computes neat initial/preset positions for a set of rendered viewport cards inside a stage.
 */
export function computeArrangeLayout(
  items: Array<{ id: string; width: number; height: number }>,
  stageWidth: number,
  stageHeight: number,
  preset: QuickArrangePreset = 'row',
): Record<string, Point> {
  const result: Record<string, Point> = {};
  if (items.length === 0) return result;

  const safeStageW = Math.max(320, stageWidth);
  const safeStageH = Math.max(200, stageHeight);

  if (preset === 'row') {
    const gap = items.length > 1 ? ROW_GAP : 0;
    const totalW =
      items.reduce((acc, item) => acc + item.width, 0) +
      Math.max(0, items.length - 1) * gap;
    const maxH = items.reduce((m, item) => Math.max(m, item.height), 0);

    let cursorX = Math.max(STAGE_PAD, Math.floor((safeStageW - totalW) / 2));
    const startY = Math.max(STAGE_PAD, Math.floor((safeStageH - maxH) / 2));

    for (const item of items) {
      result[item.id] = { x: Math.round(cursorX), y: Math.round(startY) };
      cursorX += item.width + gap;
    }
    return result;
  }

  if (preset === 'column') {
    const maxW = items.reduce((m, item) => Math.max(m, item.width), 0);
    const totalH =
      items.reduce((acc, item) => acc + item.height, 0) +
      Math.max(0, items.length - 1) * DOCK_GAP;

    const baseX = Math.max(STAGE_PAD, Math.floor((safeStageW - maxW) / 2));
    let cursorY = Math.max(STAGE_PAD, Math.floor((safeStageH - totalH) / 2));

    for (const item of items) {
      result[item.id] = { x: Math.round(baseX), y: Math.round(cursorY) };
      cursorY += item.height + DOCK_GAP;
    }
    return result;
  }

  // 'grid' (2 columns)
  const cols = Math.min(2, items.length);
  const rows = Math.ceil(items.length / cols);
  const colWidths = new Array<number>(cols).fill(0);
  const rowHeights = new Array<number>(rows).fill(0);

  items.forEach((item, idx) => {
    const c = idx % cols;
    const r = Math.floor(idx / cols);
    colWidths[c] = Math.max(colWidths[c], item.width);
    rowHeights[r] = Math.max(rowHeights[r], item.height);
  });

  const totalW =
    colWidths.reduce((a, b) => a + b, 0) + Math.max(0, cols - 1) * DOCK_GAP;
  const totalH =
    rowHeights.reduce((a, b) => a + b, 0) + Math.max(0, rows - 1) * DOCK_GAP;

  const startX = Math.max(STAGE_PAD, Math.floor((safeStageW - totalW) / 2));
  const startY = Math.max(STAGE_PAD, Math.floor((safeStageH - totalH) / 2));

  items.forEach((item, idx) => {
    const c = idx % cols;
    const r = Math.floor(idx / cols);
    let x = startX;
    for (let i = 0; i < c; i += 1) x += colWidths[i] + DOCK_GAP;
    let y = startY;
    for (let j = 0; j < r; j += 1) y += rowHeights[j] + DOCK_GAP;
    result[item.id] = { x: Math.round(x), y: Math.round(y) };
  });

  return result;
}

/**
 * Places a newly created viewport cleanly docked to the right of the rightmost existing box.
 */
export function placeNewBox(
  existing: LayoutBox[],
  newWidth: number,
  newHeight: number,
): Point {
  if (existing.length === 0) {
    return { x: STAGE_PAD, y: STAGE_PAD };
  }
  let rightmost = existing[0];
  for (const box of existing) {
    if (box.x + box.width > rightmost.x + rightmost.width) {
      rightmost = box;
    }
  }
  void newWidth;
  void newHeight;
  return {
    x: Math.round(rightmost.x + rightmost.width + DOCK_GAP),
    y: Math.round(Math.max(STAGE_PAD, rightmost.y)),
  };
}

interface AxisSnapCandidate {
  value: number;
  dist: number;
  guide: SnapGuide;
  dock?: DockRelation;
}

function rangesNear(
  aStart: number,
  aEnd: number,
  bStart: number,
  bEnd: number,
  margin: number,
): boolean {
  return aStart <= bEnd + margin && bStart <= aEnd + margin;
}

/**
 * Computes magnetic snapping while dragging a viewport container around the stage.
 * Snaps both docking seams (left/right/top/bottom + DOCK_GAP) and edge/center alignments.
 */
export function computeMagneticMove(
  movingId: string,
  rawX: number,
  rawY: number,
  width: number,
  height: number,
  others: LayoutBox[],
  options?: {
    gap?: number;
    threshold?: number;
    disableSnap?: boolean;
  },
): SnapMoveResult {
  const gap = options?.gap ?? DOCK_GAP;
  const threshold = options?.threshold ?? SNAP_THRESHOLD;
  const clampedX = Math.max(STAGE_PAD, Math.round(rawX));
  const clampedY = Math.max(STAGE_PAD, Math.round(rawY));

  if (options?.disableSnap) {
    return { x: clampedX, y: clampedY, guides: [], dockedTo: null };
  }

  let bestX: AxisSnapCandidate | null = null;
  let bestY: AxisSnapCandidate | null = null;

  const considerX = (cand: AxisSnapCandidate) => {
    if (cand.value < STAGE_PAD) return;
    if (cand.dist > threshold) return;
    if (
      !bestX ||
      cand.dist < bestX.dist ||
      (cand.dist === bestX.dist && cand.dock && !bestX.dock)
    ) {
      bestX = cand;
    }
  };

  const considerY = (cand: AxisSnapCandidate) => {
    if (cand.value < STAGE_PAD) return;
    if (cand.dist > threshold) return;
    if (
      !bestY ||
      cand.dist < bestY.dist ||
      (cand.dist === bestY.dist && cand.dock && !bestY.dock)
    ) {
      bestY = cand;
    }
  };

  // Subtle stage origin snap
  const distStageX = Math.abs(clampedX - STAGE_PAD);
  if (distStageX <= threshold * 0.6) {
    considerX({
      value: STAGE_PAD,
      dist: distStageX + 2,
      guide: {
        orientation: 'vertical',
        pos: STAGE_PAD,
        start: clampedY,
        end: clampedY + height,
        kind: 'align',
      },
    });
  }
  const distStageY = Math.abs(clampedY - STAGE_PAD);
  if (distStageY <= threshold * 0.6) {
    considerY({
      value: STAGE_PAD,
      dist: distStageY + 2,
      guide: {
        orientation: 'horizontal',
        pos: STAGE_PAD,
        start: clampedX,
        end: clampedX + width,
        kind: 'align',
      },
    });
  }

  for (const other of others) {
    if (other.id === movingId) continue;

    const nearVertically = rangesNear(
      clampedY,
      clampedY + height,
      other.y,
      other.y + other.height,
      120,
    );
    const nearHorizontally = rangesNear(
      clampedX,
      clampedX + width,
      other.x,
      other.x + other.width,
      120,
    );

    const vSpanStart = Math.min(clampedY, other.y);
    const vSpanEnd = Math.max(clampedY + height, other.y + other.height);
    const hSpanStart = Math.min(clampedX, other.x);
    const hSpanEnd = Math.max(clampedX + width, other.x + other.width);

    // X-axis docking (side-by-side)
    if (nearVertically) {
      const dockRightX = other.x + other.width + gap;
      considerX({
        value: dockRightX,
        dist: Math.abs(clampedX - dockRightX),
        dock: { targetId: other.id, side: 'right' },
        guide: {
          orientation: 'vertical',
          pos: other.x + other.width + gap / 2,
          start: vSpanStart,
          end: vSpanEnd,
          kind: 'dock',
        },
      });

      const dockLeftX = other.x - gap - width;
      considerX({
        value: dockLeftX,
        dist: Math.abs(clampedX - dockLeftX),
        dock: { targetId: other.id, side: 'left' },
        guide: {
          orientation: 'vertical',
          pos: other.x - gap / 2,
          start: vSpanStart,
          end: vSpanEnd,
          kind: 'dock',
        },
      });
    }

    // X-axis edge & center alignments
    const alignLeftX = other.x;
    considerX({
      value: alignLeftX,
      dist: Math.abs(clampedX - alignLeftX),
      guide: {
        orientation: 'vertical',
        pos: other.x,
        start: vSpanStart,
        end: vSpanEnd,
        kind: 'align',
      },
    });

    const alignRightX = other.x + other.width - width;
    considerX({
      value: alignRightX,
      dist: Math.abs(clampedX - alignRightX),
      guide: {
        orientation: 'vertical',
        pos: other.x + other.width,
        start: vSpanStart,
        end: vSpanEnd,
        kind: 'align',
      },
    });

    const alignCenterX = Math.round(other.x + (other.width - width) / 2);
    considerX({
      value: alignCenterX,
      dist: Math.abs(clampedX - alignCenterX),
      guide: {
        orientation: 'vertical',
        pos: Math.round(other.x + other.width / 2),
        start: vSpanStart,
        end: vSpanEnd,
        kind: 'align',
      },
    });

    // Y-axis docking (stacked)
    if (nearHorizontally) {
      const dockBottomY = other.y + other.height + gap;
      considerY({
        value: dockBottomY,
        dist: Math.abs(clampedY - dockBottomY),
        dock: { targetId: other.id, side: 'bottom' },
        guide: {
          orientation: 'horizontal',
          pos: other.y + other.height + gap / 2,
          start: hSpanStart,
          end: hSpanEnd,
          kind: 'dock',
        },
      });

      const dockTopY = other.y - gap - height;
      considerY({
        value: dockTopY,
        dist: Math.abs(clampedY - dockTopY),
        dock: { targetId: other.id, side: 'top' },
        guide: {
          orientation: 'horizontal',
          pos: other.y - gap / 2,
          start: hSpanStart,
          end: hSpanEnd,
          kind: 'dock',
        },
      });
    }

    // Y-axis edge & center alignments
    const alignTopY = other.y;
    considerY({
      value: alignTopY,
      dist: Math.abs(clampedY - alignTopY),
      guide: {
        orientation: 'horizontal',
        pos: other.y,
        start: hSpanStart,
        end: hSpanEnd,
        kind: 'align',
      },
    });

    const alignBottomY = other.y + other.height - height;
    considerY({
      value: alignBottomY,
      dist: Math.abs(clampedY - alignBottomY),
      guide: {
        orientation: 'horizontal',
        pos: other.y + other.height,
        start: hSpanStart,
        end: hSpanEnd,
        kind: 'align',
      },
    });

    const alignCenterY = Math.round(other.y + (other.height - height) / 2);
    considerY({
      value: alignCenterY,
      dist: Math.abs(clampedY - alignCenterY),
      guide: {
        orientation: 'horizontal',
        pos: Math.round(other.y + other.height / 2),
        start: hSpanStart,
        end: hSpanEnd,
        kind: 'align',
      },
    });
  }

  const finalX = bestX ? (bestX as AxisSnapCandidate).value : clampedX;
  const finalY = bestY ? (bestY as AxisSnapCandidate).value : clampedY;

  const guides: SnapGuide[] = [];
  if (bestX) {
    const g = (bestX as AxisSnapCandidate).guide;
    guides.push({
      ...g,
      start: Math.min(g.start, finalY),
      end: Math.max(g.end, finalY + height),
    });
  }
  if (bestY) {
    const g = (bestY as AxisSnapCandidate).guide;
    guides.push({
      ...g,
      start: Math.min(g.start, finalX),
      end: Math.max(g.end, finalX + width),
    });
  }

  const dockedTo =
    (bestX as AxisSnapCandidate | null)?.dock ??
    (bestY as AxisSnapCandidate | null)?.dock ??
    null;

  return {
    x: Math.round(finalX),
    y: Math.round(finalY),
    guides,
    dockedTo,
  };
}

/**
 * Computes magnetic edge snapping while resizing ("molding") a container's right/bottom edges
 * so users can easily align widths, heights, and dock seams with sibling containers.
 */
export function computeMagneticResize(
  resizingId: string,
  origin: Point,
  rawWidth: number,
  rawHeight: number,
  edges: { right: boolean; bottom: boolean },
  others: LayoutBox[],
  options?: {
    minWidth?: number;
    minHeight?: number;
    maxWidth?: number;
    maxHeight?: number;
    gap?: number;
    threshold?: number;
    disableSnap?: boolean;
  },
): SnapResizeResult {
  const minW = options?.minWidth ?? 180;
  const minH = options?.minHeight ?? 180;
  const maxW = options?.maxWidth ?? 3840;
  const maxH = options?.maxHeight ?? 3840;
  const gap = options?.gap ?? DOCK_GAP;
  const threshold = options?.threshold ?? SNAP_THRESHOLD;

  const clampedW = Math.max(minW, Math.min(maxW, Math.round(rawWidth)));
  const clampedH = Math.max(minH, Math.min(maxH, Math.round(rawHeight)));

  if (options?.disableSnap) {
    return { width: clampedW, height: clampedH, guides: [] };
  }

  let bestW: AxisSnapCandidate | null = null;
  let bestH: AxisSnapCandidate | null = null;

  const considerW = (cand: AxisSnapCandidate) => {
    if (cand.value < minW || cand.value > maxW) return;
    if (cand.dist > threshold) return;
    if (!bestW || cand.dist < bestW.dist) {
      bestW = cand;
    }
  };

  const considerH = (cand: AxisSnapCandidate) => {
    if (cand.value < minH || cand.value > maxH) return;
    if (cand.dist > threshold) return;
    if (!bestH || cand.dist < bestH.dist) {
      bestH = cand;
    }
  };

  for (const other of others) {
    if (other.id === resizingId) continue;

    if (edges.right) {
      const vStart = Math.min(origin.y, other.y);
      const vEnd = Math.max(origin.y + clampedH, other.y + other.height);

      // Snap right edge flush against other's left edge (minus gap)
      const dockRightW = other.x - gap - origin.x;
      considerW({
        value: dockRightW,
        dist: Math.abs(clampedW - dockRightW),
        guide: {
          orientation: 'vertical',
          pos: other.x - gap / 2,
          start: vStart,
          end: vEnd,
          kind: 'dock',
        },
      });

      // Align right edge with other's right edge
      const alignRightW = other.x + other.width - origin.x;
      considerW({
        value: alignRightW,
        dist: Math.abs(clampedW - alignRightW),
        guide: {
          orientation: 'vertical',
          pos: other.x + other.width,
          start: vStart,
          end: vEnd,
          kind: 'align',
        },
      });
    }

    if (edges.bottom) {
      const hStart = Math.min(origin.x, other.x);
      const hEnd = Math.max(origin.x + clampedW, other.x + other.width);

      // Snap bottom edge flush against other's top edge (minus gap)
      const dockBottomH = other.y - gap - origin.y;
      considerH({
        value: dockBottomH,
        dist: Math.abs(clampedH - dockBottomH),
        guide: {
          orientation: 'horizontal',
          pos: other.y - gap / 2,
          start: hStart,
          end: hEnd,
          kind: 'dock',
        },
      });

      // Align bottom edge with other's bottom edge (matching visual heights!)
      const alignBottomH = other.y + other.height - origin.y;
      considerH({
        value: alignBottomH,
        dist: Math.abs(clampedH - alignBottomH),
        guide: {
          orientation: 'horizontal',
          pos: other.y + other.height,
          start: hStart,
          end: hEnd,
          kind: 'align',
        },
      });
    }
  }

  const finalW = bestW ? (bestW as AxisSnapCandidate).value : clampedW;
  const finalH = bestH ? (bestH as AxisSnapCandidate).value : clampedH;
  const guides: SnapGuide[] = [];
  if (bestW) guides.push((bestW as AxisSnapCandidate).guide);
  if (bestH) guides.push((bestH as AxisSnapCandidate).guide);

  return {
    width: Math.round(finalW),
    height: Math.round(finalH),
    guides,
  };
}

/**
 * Clamps logical viewport dimensions to valid Electron/IPC bounds.
 */
export function clampLogicalDimension(value: number): number {
  return Math.max(
    MIN_VIEWPORT_LOGICAL_SIZE,
    Math.min(MAX_VIEWPORT_LOGICAL_SIZE, Math.round(value)),
  );
}
