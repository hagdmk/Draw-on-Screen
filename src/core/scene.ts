import { hitTest } from "./geometry";
import type { FreehandTool, InputPoint, Item, Point, Shape, ShapeTool, Stroke, TextItem } from "./types";

interface Style {
  color: string;
  size: number;
}

/**
 * A whole scene with its undo/redo history, for an overlay that opens later (a screen plugged
 * in while the app runs). Items are listed once and history refers to them by their place in
 * `items`, since the snapshots in the history share most of their items. (Not by id: a moved
 * item keeps its id, so one id can stand for the item before and after a move.)
 */
export interface SceneSnapshot {
  items: Item[];
  list: number[];
  undo: number[][];
  redo: number[][];
  nextId: number;
  selected?: number[];
}

/**
 * Holds every drawn item plus undo/redo history.
 * History stores whole snapshots of the item list; items are immutable once committed,
 * so snapshots share item objects and stay cheap.
 */
export class Scene {
  private list: Item[] = [];
  private undoStack: Item[][] = [];
  private redoStack: Item[][] = [];
  private nextId = 1;
  private active: Stroke | Shape | null = null;
  /** The item list as it was when the current eraser gesture began. */
  private eraseBase: Item[] | null = null;
  /** The item list as it was when the current move began, and the ids being moved. */
  private moveBase: Item[] | null = null;
  private moveIds = new Set<number>();
  /** Ids picked with the select tool. Not part of the history; ids of removed items are skipped. */
  private selectedIds = new Set<number>();

  get items(): readonly Item[] {
    return this.list;
  }

  /** The selected items that are still in the drawing, bottom to top. */
  get selection(): Item[] {
    if (this.selectedIds.size === 0) return [];
    return this.list.filter((item) => this.selectedIds.has(item.id));
  }

  select(ids: readonly number[]): void {
    this.selectedIds = new Set(ids);
  }

  get activeItem(): Stroke | Shape | null {
    return this.active;
  }

  beginStroke(tool: FreehandTool, point: InputPoint, style: Style, simulatePressure: boolean): void {
    this.active = { kind: "stroke", id: this.nextId++, tool, points: [point], simulatePressure, ...style };
  }

  beginShape(tool: ShapeTool, point: Point, style: Style): void {
    this.active = { kind: "shape", id: this.nextId++, tool, start: point, end: point, ...style };
  }

  /** Adds a point to the stroke being drawn, or moves the free end of the shape. */
  extend(point: InputPoint): void {
    if (!this.active) return;
    if (this.active.kind === "stroke") this.active.points.push(point);
    else this.active.end = [point[0], point[1]];
  }

  endItem(): void {
    const item = this.active;
    this.active = null;
    if (!item) return;
    // A click with a shape tool would leave an invisible zero-size shape.
    if (item.kind === "shape" && item.start[0] === item.end[0] && item.start[1] === item.end[1]) return;
    this.commit([...this.list, item]);
  }

  cancelItem(): void {
    this.active = null;
  }

  beginErase(): void {
    this.eraseBase = this.list;
  }

  /** Removes every item touching the eraser; the whole gesture is one undo step. */
  eraseAt(point: Point, radius: number): boolean {
    if (!this.eraseBase) return false;
    const remaining = this.list.filter((item) => !hitTest(item, point, radius));
    if (remaining.length === this.list.length) return false;
    this.list = remaining;
    return true;
  }

  endErase(): void {
    const base = this.eraseBase;
    this.eraseBase = null;
    if (!base || base.length === this.list.length) return;
    this.undoStack.push(base);
    this.redoStack = [];
  }

  beginMove(ids: readonly number[]): void {
    this.moveBase = this.list;
    this.moveIds = new Set(ids);
  }

  /**
   * Places the moving items (dx, dy) away from where they were when the move began. The
   * distance is the total so far, not a step, so a missed or repeated op can't make screens drift.
   */
  moveTo(dx: number, dy: number): boolean {
    const base = this.moveBase;
    if (!base) return false;
    if (dx === 0 && dy === 0) {
      this.list = base;
      return true;
    }
    this.list = base.map((item) => {
      if (!this.moveIds.has(item.id)) return item;
      const [ox, oy] = item.offset ?? [0, 0];
      return { ...item, offset: [ox + dx, oy + dy] };
    });
    return true;
  }

  /** Ends a move; the whole drag is one undo step, and a click that moved nothing adds none. */
  endMove(): void {
    const base = this.moveBase;
    this.moveBase = null;
    this.moveIds = new Set();
    if (!base) return;
    const moved = this.list.some((item, i) => item !== base[i]);
    if (!moved) {
      this.list = base;
      return;
    }
    this.undoStack.push(base);
    this.redoStack = [];
  }

  /** Removes the given items as one undo step. */
  deleteItems(ids: readonly number[]): boolean {
    const doomed = new Set(ids);
    const remaining = this.list.filter((item) => !doomed.has(item.id));
    if (remaining.length === this.list.length) return false;
    this.commit(remaining);
    return true;
  }

  /** Adds typed text as one undo step; empty text adds nothing. */
  addText(at: Point, text: string, style: Style, box: { width: number; height: number }): void {
    if (text.trim() === "") return;
    const item: TextItem = { kind: "text", id: this.nextId++, text, at, ...style, ...box };
    this.commit([...this.list, item]);
  }

  /** Changes the words of a text item as one undo step; emptying it removes it. */
  editText(id: number, text: string, box: { width: number; height: number }): boolean {
    const index = this.list.findIndex((item) => item.id === id);
    const item = this.list[index];
    if (item?.kind !== "text" || item.text === text) return false;
    if (text.trim() === "") return this.deleteItems([id]);
    const next = [...this.list];
    next[index] = { ...item, text, ...box };
    this.commit(next);
    return true;
  }

  clear(): void {
    if (this.list.length === 0) return;
    this.commit([]);
  }

  undo(): boolean {
    const previous = this.undoStack.pop();
    if (!previous) return false;
    this.redoStack.push(this.list);
    this.list = previous;
    return true;
  }

  redo(): boolean {
    const next = this.redoStack.pop();
    if (!next) return false;
    this.undoStack.push(this.list);
    this.list = next;
    return true;
  }

  snapshot(): SceneSnapshot {
    const index = new Map<Item, number>();
    const items: Item[] = [];
    const refs = (list: Item[]) =>
      list.map((item) => {
        let i = index.get(item);
        if (i === undefined) {
          i = items.push(item) - 1;
          index.set(item, i);
        }
        return i;
      });
    const list = refs(this.list);
    const undo = this.undoStack.map(refs);
    const redo = this.redoStack.map(refs);
    return { items, list, undo, redo, nextId: this.nextId, selected: [...this.selectedIds] };
  }

  /** Replaces this scene with a snapshot; an item being drawn, erased or moved is dropped. */
  restore(snapshot: SceneSnapshot): void {
    // Moved copies share their points with the original again, as they did before the trip.
    // JSON gives each copy its own points array.
    const points = new Map<number, Stroke["points"]>();
    for (const item of snapshot.items) {
      if (item.kind !== "stroke") continue;
      const shared = points.get(item.id);
      if (shared) item.points = shared;
      else points.set(item.id, item.points);
    }
    const items = (refs: number[]) => refs.flatMap((i) => snapshot.items[i] ?? []);
    this.list = items(snapshot.list);
    this.undoStack = snapshot.undo.map(items);
    this.redoStack = snapshot.redo.map(items);
    this.nextId = snapshot.nextId;
    this.selectedIds = new Set(snapshot.selected ?? []);
    this.active = null;
    this.eraseBase = null;
    this.moveBase = null;
    this.moveIds = new Set();
  }

  private commit(next: Item[]): void {
    this.undoStack.push(this.list);
    this.redoStack = [];
    this.list = next;
  }
}
