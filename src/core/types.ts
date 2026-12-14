/**
 * A sampled input point: x, y in desktop coordinates (shared by every screen, see main.ts)
 * and pen pressure in [0, 1].
 */
export type InputPoint = [x: number, y: number, pressure: number];
export type Point = [x: number, y: number];

export type FreehandTool = "pen" | "brush" | "highlighter";
export type ShapeTool = "line" | "arrow" | "rect" | "ellipse";
export type Tool = FreehandTool | ShapeTool | "eraser" | "select" | "text";

/** Special color value: the stroke cycles through hues along its length. */
export const RAINBOW = "rainbow";

/**
 * How drawing behaves with several screens:
 * - "single": a stroke stays on the screen where it started (the screen under the pointer).
 * - "span": a stroke carries on across screens as the pointer moves between them.
 */
export type ScreenMode = "single" | "span";

/** What the toolbar currently has selected. */
export interface ToolState {
  tool: Tool;
  color: string;
  size: number;
  screens: ScreenMode;
}

interface ItemBase {
  id: number;
  color: string;
  size: number;
  /**
   * How far the item was moved since it was drawn. Moving makes a new item object that shares
   * the original points and only changes this, so a move costs a few bytes, not a copy of the line.
   */
  offset?: Point;
}

/** A freehand stroke stored as vector data, so it can be erased or selected later. */
export interface Stroke extends ItemBase {
  kind: "stroke";
  tool: FreehandTool;
  points: InputPoint[];
  /** True for mouse/touch input, where pressure is derived from speed instead of the device. */
  simulatePressure: boolean;
}

/** A shape defined by the two corners (or ends) of the drag that created it. */
export interface Shape extends ItemBase {
  kind: "shape";
  tool: ShapeTool;
  start: Point;
  end: Point;
}

/**
 * Typed text. `size` is the font size; `at` is the top-left corner. The box is measured once,
 * by the overlay where it was typed, and sent along, so every screen hit-tests the same box.
 */
export interface TextItem extends ItemBase {
  kind: "text";
  text: string;
  at: Point;
  width: number;
  height: number;
}

export type Item = Stroke | Shape | TextItem;

/** Font for text items; the size goes in front. */
export const TEXT_FONT = 'system-ui, -apple-system, "Segoe UI", sans-serif';
export const TEXT_WEIGHT = 600;
/** Line height as a multiple of the font size. */
export const TEXT_LINE_HEIGHT = 1.25;

/** Font size for each toolbar thickness (thin, medium, thick), in CSS pixels. */
export function textFontSize(thickness: number): number {
  return thickness * 4 + 12;
}

export const FREEHAND_TOOLS: readonly FreehandTool[] = ["pen", "brush", "highlighter"];
export const SHAPE_TOOLS: readonly ShapeTool[] = ["line", "arrow", "rect", "ellipse"];

export function isFreehandTool(tool: Tool): tool is FreehandTool {
  return (FREEHAND_TOOLS as readonly Tool[]).includes(tool);
}

export function isShapeTool(tool: Tool): tool is ShapeTool {
  return (SHAPE_TOOLS as readonly Tool[]).includes(tool);
}
