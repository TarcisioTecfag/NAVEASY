import { describe, expect, it } from 'vitest';
import {
  clampLogicalDimension,
  computeArrangeLayout,
  computeMagneticMove,
  computeMagneticResize,
  DOCK_GAP,
  placeNewBox,
  STAGE_PAD,
  type LayoutBox,
} from '../src/renderer/utils/viewportLayout';

describe('viewportLayout — Drag, Magnetic Snap & Mold Engine', () => {
  it('computes clean row, column, and grid presets centered inside stage', () => {
    const items = [
      { id: 'desktop', width: 600, height: 400 },
      { id: 'tablet', width: 320, height: 440 },
    ];

    const row = computeArrangeLayout(items, 1200, 700, 'row');
    expect(row.desktop.x).toBeGreaterThanOrEqual(STAGE_PAD);
    expect(row.tablet.x).toBe(row.desktop.x + 600 + 12);
    expect(row.desktop.y).toBe(row.tablet.y);

    const col = computeArrangeLayout(items, 1200, 700, 'column');
    expect(col.desktop.x).toBe(col.tablet.x);
    expect(col.tablet.y).toBe(col.desktop.y + 400 + DOCK_GAP);

    const grid = computeArrangeLayout(
      [
        ...items,
        { id: 'mobile', width: 220, height: 420 },
      ],
      1200,
      900,
      'grid',
    );
    expect(grid.mobile.x).toBe(grid.desktop.x);
    expect(grid.mobile.y).toBe(grid.desktop.y + 440 + DOCK_GAP);
  });

  it('magnetically docks a Tablet right beside a Desktop and aligns top edges simultaneously', () => {
    const desktop: LayoutBox = {
      id: 'desktop',
      x: 40,
      y: 40,
      width: 700,
      height: 460,
    };

    // Drag Tablet within snap threshold of Desktop's right edge (+gap) and top edge
    const moved = computeMagneticMove(
      'tablet',
      desktop.x + desktop.width + DOCK_GAP + 10, // 10px off on X
      desktop.y + 9, // 9px off on Y
      380,
      500,
      [desktop],
    );

    expect(moved.x).toBe(desktop.x + desktop.width + DOCK_GAP);
    expect(moved.y).toBe(desktop.y);
    expect(moved.dockedTo).toEqual({ targetId: 'desktop', side: 'right' });
    expect(moved.guides.length).toBe(2);
    expect(moved.guides.some((g) => g.orientation === 'vertical' && g.kind === 'dock')).toBe(true);
    expect(moved.guides.some((g) => g.orientation === 'horizontal' && g.kind === 'align')).toBe(true);
  });

  it('magnetically docks a container to the left, top, and bottom of a sibling container', () => {
    const desktop: LayoutBox = {
      id: 'desktop',
      x: 450,
      y: 350,
      width: 600,
      height: 400,
    };

    const dockLeft = computeMagneticMove(
      'tablet',
      desktop.x - DOCK_GAP - 320 - 8,
      desktop.y + 5,
      320,
      400,
      [desktop],
    );
    expect(dockLeft.x).toBe(desktop.x - DOCK_GAP - 320);
    expect(dockLeft.y).toBe(desktop.y);
    expect(dockLeft.dockedTo).toEqual({ targetId: 'desktop', side: 'left' });

    const dockBelow = computeMagneticMove(
      'tablet',
      desktop.x + 6,
      desktop.y + desktop.height + DOCK_GAP + 7,
      320,
      300,
      [desktop],
    );
    expect(dockBelow.x).toBe(desktop.x);
    expect(dockBelow.y).toBe(desktop.y + desktop.height + DOCK_GAP);
    expect(dockBelow.dockedTo).toEqual({ targetId: 'desktop', side: 'bottom' });

    const dockAbove = computeMagneticMove(
      'tablet',
      desktop.x - 5,
      desktop.y - DOCK_GAP - 280 + 9,
      320,
      280,
      [desktop],
    );
    expect(dockAbove.x).toBe(desktop.x);
    expect(dockAbove.y).toBe(desktop.y - DOCK_GAP - 280);
    expect(dockAbove.dockedTo).toEqual({ targetId: 'desktop', side: 'top' });
  });

  it('respects disableSnap (Alt bypass) and never places containers outside STAGE_PAD', () => {
    const desktop: LayoutBox = { id: 'desktop', x: 40, y: 40, width: 600, height: 400 };
    const free = computeMagneticMove('tablet', -50, 44, 300, 400, [desktop], {
      disableSnap: true,
    });
    expect(free.x).toBe(STAGE_PAD);
    expect(free.y).toBe(44);
    expect(free.guides).toHaveLength(0);
    expect(free.dockedTo).toBeNull();
  });

  it('snaps molded/resized bottom and right edges flush with sibling containers', () => {
    const desktop: LayoutBox = {
      id: 'desktop',
      x: 40,
      y: 40,
      width: 600,
      height: 460,
    };

    // Resizing Tablet positioned to the right of Desktop so its bottom aligns with Desktop's bottom
    const resized = computeMagneticResize(
      'tablet',
      { x: 648, y: 40 },
      360,
      470, // 10px taller than Desktop's 460
      { right: false, bottom: true },
      [desktop],
    );

    expect(resized.height).toBe(460);
    expect(resized.guides).toHaveLength(1);
    expect(resized.guides[0].orientation).toBe('horizontal');
  });

  it('places newly added viewports cleanly docked to the right of rightmost box & clamps logical sizes', () => {
    const pos = placeNewBox(
      [
        { id: 'a', x: 20, y: 30, width: 400, height: 300 },
        { id: 'b', x: 428, y: 30, width: 280, height: 300 },
      ],
      300,
      500,
    );
    expect(pos).toEqual({ x: 428 + 280 + DOCK_GAP, y: 30 });
    expect(clampLogicalDimension(100)).toBe(240);
    expect(clampLogicalDimension(5000)).toBe(3840);
    expect(clampLogicalDimension(820.6)).toBe(821);
  });
});
