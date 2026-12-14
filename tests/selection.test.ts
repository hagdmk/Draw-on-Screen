import { describe, expect, it } from "vitest";
import { hitTest, itemBounds, rectFromPoints, topItemAt, touchesRect } from "../src/core/geometry";
import { applyOp, type SceneOp } from "../src/core/ops";
import { Scene } from "../src/core/scene";
import type { Item } from "../src/core/types";

const style = { color: "#000", size: 4 };

function drawLine(scene: Scene, y: number): Item {
  scene.beginStroke("pen", [0, y, 0.5], style, true);
  scene.extend([100, y, 0.5]);
  scene.endItem();
  return scene.items[scene.items.length - 1];
}

describe("picking items", () => {
  it("picks the topmost item under the pointer", () => {
    const scene = new Scene();
    const bottom = drawLine(scene, 0);
    const top = drawLine(scene, 2);
    expect(topItemAt(scene.items, [50, 1], 4)?.id).toBe(top.id);
    expect(topItemAt(scene.items, [50, -3], 2)?.id).toBe(bottom.id);
    expect(topItemAt(scene.items, [50, 60], 4)).toBeNull();
  });

  it("selects items the box touches, even partly", () => {
    const scene = new Scene();
    drawLine(scene, 0);
    drawLine(scene, 50);
    drawLine(scene, 100);
    const box = rectFromPoints([90, -10], [200, 60]);
    expect(scene.items.filter((item) => touchesRect(item, box)).map((item) => item.id)).toEqual([1, 2]);
  });

  it("does not pick a rectangle from inside its empty middle", () => {
    const scene = new Scene();
    scene.beginShape("rect", [0, 0], style);
    scene.extend([100, 100, 0.5]);
    scene.endItem();
    const rect = scene.items[0];
    expect(touchesRect(rect, rectFromPoints([40, 40], [60, 60]))).toBe(false);
    expect(touchesRect(rect, rectFromPoints([-5, 40], [5, 60]))).toBe(true);
  });

  it("follows an item after it moves", () => {
    const scene = new Scene();
    const line = drawLine(scene, 0);
    scene.beginMove([line.id]);
    scene.moveTo(0, 200);
    scene.endMove();
    const moved = scene.items[0];
    expect(hitTest(moved, [50, 200], 1)).toBe(true);
    expect(hitTest(moved, [50, 0], 1)).toBe(false);
    expect(itemBounds(moved).minY).toBeGreaterThan(190);
    expect(touchesRect(moved, rectFromPoints([0, 190], [10, 210]))).toBe(true);
  });
});

describe("moving and deleting", () => {
  it("moves items as one undo step and shares their points", () => {
    const scene = new Scene();
    const a = drawLine(scene, 0);
    const b = drawLine(scene, 50);
    scene.beginMove([a.id]);
    scene.moveTo(5, 5);
    scene.moveTo(10, 20);
    scene.endMove();
    const [movedA, sameB] = scene.items;
    expect(movedA).toMatchObject({ id: a.id, offset: [10, 20] });
    expect(movedA.kind === "stroke" && a.kind === "stroke" && movedA.points === a.points).toBe(true);
    expect(sameB).toBe(b);

    scene.undo();
    expect(scene.items[0]).toBe(a);
    scene.redo();
    expect(scene.items[0]).toMatchObject({ offset: [10, 20] });
  });

  it("adds offsets when an item is moved again", () => {
    const scene = new Scene();
    const a = drawLine(scene, 0);
    for (const [dx, dy] of [[10, 0], [0, 30]]) {
      scene.beginMove([a.id]);
      scene.moveTo(dx, dy);
      scene.endMove();
    }
    expect(scene.items[0].offset).toEqual([10, 30]);
  });

  it("adds no history for a click that moves nothing", () => {
    const scene = new Scene();
    const a = drawLine(scene, 0);
    scene.beginMove([a.id]);
    scene.moveTo(0, 0);
    scene.endMove();
    scene.undo();
    expect(scene.items).toHaveLength(0);
  });

  it("deletes only the selected items and keeps the selection to existing ones", () => {
    const scene = new Scene();
    const a = drawLine(scene, 0);
    drawLine(scene, 50);
    scene.select([a.id]);
    expect(scene.selection.map((item) => item.id)).toEqual([a.id]);
    expect(scene.deleteItems([a.id])).toBe(true);
    expect(scene.items).toHaveLength(1);
    expect(scene.selection).toEqual([]);
    scene.undo();
    expect(scene.items).toHaveLength(2);
  });

  it("keeps two screens identical through select, move and delete ops", () => {
    const local = new Scene();
    const remote = new Scene();
    const ops: SceneOp[] = [
      { op: "stroke", tool: "pen", point: [0, 0, 0.5], style, simulatePressure: true },
      { op: "extend", points: [[100, 0, 0.5]] },
      { op: "end" },
      { op: "shape", tool: "ellipse", point: [0, 50], style },
      { op: "extend", points: [[40, 90, 0.5]] },
      { op: "end" },
      { op: "select", ids: [1, 2] },
      { op: "move-begin", ids: [1, 2] },
      { op: "move", dx: 3, dy: 4 },
      { op: "move", dx: 30, dy: 40 },
      { op: "move-end" },
      { op: "delete", ids: [2] },
    ];
    for (const op of ops) {
      applyOp(local, op);
      applyOp(remote, op);
    }
    expect(remote.items).toEqual(local.items);
    expect(local.items).toEqual([expect.objectContaining({ id: 1, offset: [30, 40] })]);
  });

  it("keeps the item before and after a move apart in a snapshot", () => {
    const source = new Scene();
    const a = drawLine(source, 0);
    source.beginMove([a.id]);
    source.moveTo(0, 100);
    source.endMove();

    const copy = new Scene();
    copy.restore(JSON.parse(JSON.stringify(source.snapshot())));
    expect(copy.items).toEqual(source.items);
    copy.undo();
    expect(copy.items[0].offset).toBeUndefined();
    // The copies share their points again, as in the source.
    copy.redo();
    const restored = copy.items[0];
    copy.undo();
    const original = copy.items[0];
    expect(restored.kind === "stroke" && original.kind === "stroke" && restored.points === original.points).toBe(true);
  });
});
