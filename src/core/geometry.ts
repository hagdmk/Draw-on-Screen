import type { Item, Point, ShapeTool } from "./types";

/** A point or an input point (x, y, pressure); only x and y are used. */
type XY = readonly number[];

export function distanceToSegment(p: XY, a: XY, b: XY): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lengthSq = dx * dx + dy * dy;
  const t =
    lengthSq === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lengthSq));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

function distanceToPolyline(p: XY, points: readonly XY[]): number {
  if (points.length === 1) return Math.hypot(p[0] - points[0][0], p[1] - points[0][1]);
  let best = Infinity;
  for (let i = 1; i < points.length; i++) {
    best = Math.min(best, distanceToSegment(p, points[i - 1], points[i]));
  }
  return best;
}

/** The outline of a shape as a polyline, used for hit testing. */
export function shapeOutline(tool: ShapeTool, start: Point, end: Point): Point[] {
  const [x0, y0] = start;
  const [x1, y1] = end;
  switch (tool) {
    case "line":
    case "arrow":
      return [start, end];
    case "rect":
      return [
        [x0, y0],
        [x1, y0],
        [x1, y1],
        [x0, y1],
        [x0, y0],
      ];
    case "ellipse": {
      const cx = (x0 + x1) / 2;
      const cy = (y0 + y1) / 2;
      const rx = Math.abs(x1 - x0) / 2;
      const ry = Math.abs(y1 - y0) / 2;
      const steps = 48;
      return Array.from({ length: steps + 1 }, (_, i): Point => {
        const angle = (i / steps) * Math.PI * 2;
        return [cx + rx * Math.cos(angle), cy + ry * Math.sin(angle)];
      });
    }
  }
}

/** The item's line as a polyline, where it was drawn (before any move). Text is its box. */
function outlineOf(item: Item): readonly XY[] {
  if (item.kind === "stroke") return item.points;
  if (item.kind === "shape") return shapeOutline(item.tool, item.start, item.end);
  const [x, y] = item.at;
  return [
    [x, y],
    [x + item.width, y],
    [x + item.width, y + item.height],
    [x, y + item.height],
    [x, y],
  ];
}

/** A text item's box where it is now. */
function textBox(item: Item & { kind: "text" }): Rect {
  const [dx, dy] = item.offset ?? [0, 0];
  const [x, y] = item.at;
  return { minX: x + dx, minY: y + dy, maxX: x + dx + item.width, maxY: y + dy + item.height };
}

/** A point moved back by the item's offset, so it can be tested against the item as drawn. */
function toItemSpace(item: Item, p: Point): Point {
  return item.offset ? [p[0] - item.offset[0], p[1] - item.offset[1]] : p;
}

/** True when a circle of the given radius around p touches the item's visible line. */
export function hitTest(item: Item, p: Point, radius: number): boolean {
  // Text is picked anywhere in its box, not only on the letters.
  if (item.kind === "text") {
    const box = textBox(item);
    return p[0] >= box.minX - radius && p[0] <= box.maxX + radius && p[1] >= box.minY - radius && p[1] <= box.maxY + radius;
  }
  const reach = radius + item.size / 2;
  return distanceToPolyline(toItemSpace(item, p), outlineOf(item)) <= reach;
}

/** An axis-aligned box in desktop coordinates. */
export interface Rect {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export function rectFromPoints(a: Point, b: Point): Rect {
  return { minX: Math.min(a[0], b[0]), minY: Math.min(a[1], b[1]), maxX: Math.max(a[0], b[0]), maxY: Math.max(a[1], b[1]) };
}

function rectsOverlap(a: Rect, b: Rect): boolean {
  return a.minX <= b.maxX && b.minX <= a.maxX && a.minY <= b.maxY && b.minY <= a.maxY;
}

export function rectContains(r: Rect, p: Point): boolean {
  return p[0] >= r.minX && p[0] <= r.maxX && p[1] >= r.minY && p[1] <= r.maxY;
}

/** How far the painted line can reach past the item's points: brush and highlighter draw wider. */
function inkReach(item: Item): number {
  if (item.kind === "shape" && item.tool === "arrow") return Math.max(item.size * 4, 14);
  return item.kind === "stroke" ? item.size * 1.5 : item.size / 2;
}

// Boxes of items as drawn. Items never change once committed, and a moved copy shares its
// points, so the box is cached per points array (or per shape) and shifted by the offset.
const boundsCache = new WeakMap<object, Rect>();

/**
 * The box around everything the item paints, in desktop coordinates. Only for committed items:
 * the item being drawn still grows, and its box would be cached too early.
 */
export function itemBounds(item: Item): Rect {
  if (item.kind === "text") return textBox(item);
  const key = item.kind === "stroke" ? item.points : item;
  let base = boundsCache.get(key);
  if (!base) {
    base = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
    for (const [x, y] of outlineOf(item)) {
      base.minX = Math.min(base.minX, x);
      base.minY = Math.min(base.minY, y);
      base.maxX = Math.max(base.maxX, x);
      base.maxY = Math.max(base.maxY, y);
    }
    const pad = inkReach(item);
    base = { minX: base.minX - pad, minY: base.minY - pad, maxX: base.maxX + pad, maxY: base.maxY + pad };
    boundsCache.set(key, base);
  }
  const [dx, dy] = item.offset ?? [0, 0];
  return { minX: base.minX + dx, minY: base.minY + dy, maxX: base.maxX + dx, maxY: base.maxY + dy };
}

/** The box around several items, or null when there are none. */
export function unionBounds(items: readonly Item[]): Rect | null {
  if (items.length === 0) return null;
  return items.map(itemBounds).reduce((a, b) => ({
    minX: Math.min(a.minX, b.minX),
    minY: Math.min(a.minY, b.minY),
    maxX: Math.max(a.maxX, b.maxX),
    maxY: Math.max(a.maxY, b.maxY),
  }));
}

/** True when the segment a-b passes through the rectangle (Liang-Barsky clipping). */
function segmentHitsRect(a: XY, b: XY, r: Rect): boolean {
  let t0 = 0;
  let t1 = 1;
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const edges: [number, number][] = [
    [-dx, a[0] - r.minX],
    [dx, r.maxX - a[0]],
    [-dy, a[1] - r.minY],
    [dy, r.maxY - a[1]],
  ];
  for (const [p, q] of edges) {
    if (p === 0) {
      if (q < 0) return false;
    } else {
      const t = q / p;
      if (p < 0) t0 = Math.max(t0, t);
      else t1 = Math.min(t1, t);
      if (t0 > t1) return false;
    }
  }
  return true;
}

/** True when any part of the item's line lies inside the rectangle. */
export function touchesRect(item: Item, r: Rect): boolean {
  if (!rectsOverlap(itemBounds(item), r)) return false;
  if (item.kind === "text") return true;
  const [dx, dy] = item.offset ?? [0, 0];
  // Move the box into the item's own space, widened by half the line so its edge counts.
  const half = item.size / 2;
  const local = { minX: r.minX - dx - half, minY: r.minY - dy - half, maxX: r.maxX - dx + half, maxY: r.maxY - dy + half };
  const outline = outlineOf(item);
  if (outline.length === 1) return rectContains(local, [outline[0][0], outline[0][1]]);
  for (let i = 1; i < outline.length; i++) {
    if (segmentHitsRect(outline[i - 1], outline[i], local)) return true;
  }
  return false;
}

/** The topmost item whose line is within radius of p. */
export function topItemAt(items: readonly Item[], p: Point, radius: number): Item | null {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    const box = itemBounds(item);
    if (p[0] < box.minX - radius || p[0] > box.maxX + radius || p[1] < box.minY - radius || p[1] > box.maxY + radius) {
      continue;
    }
    if (hitTest(item, p, radius)) return item;
  }
  return null;
}

/**
 * Adjusts a shape's end point while Shift is held: lines snap to 45-degree steps,
 * rectangles and ellipses become squares and circles.
 */
export function constrainEnd(tool: ShapeTool, start: Point, end: Point): Point {
  const dx = end[0] - start[0];
  const dy = end[1] - start[1];
  if (tool === "line" || tool === "arrow") {
    const step = Math.PI / 4;
    const angle = Math.round(Math.atan2(dy, dx) / step) * step;
    const length = Math.hypot(dx, dy);
    return [start[0] + Math.cos(angle) * length, start[1] + Math.sin(angle) * length];
  }
  const side = Math.max(Math.abs(dx), Math.abs(dy));
  return [start[0] + Math.sign(dx || 1) * side, start[1] + Math.sign(dy || 1) * side];
}
