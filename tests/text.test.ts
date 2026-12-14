import { describe, expect, it } from "vitest";
import { hitTest, itemBounds, rectFromPoints, topItemAt, touchesRect } from "../src/core/geometry";
import { applyOp, type SceneOp } from "../src/core/ops";
import { Scene } from "../src/core/scene";

const style = { color: "#000", size: 36 };
const box = { width: 120, height: 45 };

function addText(scene: Scene, text = "Hello") {
  scene.addText([100, 100], text, style, box);
  return scene.items[scene.items.length - 1];
}

describe("text items", () => {
  it("adds text as one undo step and skips empty text", () => {
    const scene = new Scene();
    scene.addText([0, 0], "   ", style, box);
    expect(scene.items).toHaveLength(0);
    const item = addText(scene);
    expect(item).toMatchObject({ kind: "text", text: "Hello", at: [100, 100], width: 120, height: 45 });
    scene.undo();
    expect(scene.items).toHaveLength(0);
  });

  it("edits text in place, keeps its id and position, and removes it when emptied", () => {
    const scene = new Scene();
    const item = addText(scene);
    expect(scene.editText(item.id, "Hello\nworld", { width: 120, height: 90 })).toBe(true);
    expect(scene.items[0]).toMatchObject({ id: item.id, text: "Hello\nworld", at: [100, 100], height: 90 });
    expect(scene.editText(item.id, "Hello\nworld", box)).toBe(false);
    scene.undo();
    expect(scene.items[0]).toMatchObject({ text: "Hello" });
    expect(scene.editText(item.id, "", box)).toBe(true);
    expect(scene.items).toHaveLength(0);
  });

  it("is picked anywhere in its box, also after a move", () => {
    const scene = new Scene();
    const item = addText(scene);
    expect(hitTest(item, [150, 120], 0)).toBe(true);
    expect(hitTest(item, [50, 120], 0)).toBe(false);
    expect(topItemAt(scene.items, [219, 144], 0)?.id).toBe(item.id);
    expect(itemBounds(item)).toEqual({ minX: 100, minY: 100, maxX: 220, maxY: 145 });
    expect(touchesRect(item, rectFromPoints([0, 0], [101, 101]))).toBe(true);
    expect(touchesRect(item, rectFromPoints([0, 0], [99, 99]))).toBe(false);

    scene.beginMove([item.id]);
    scene.moveTo(0, 300);
    scene.endMove();
    expect(hitTest(scene.items[0], [150, 420], 0)).toBe(true);
    expect(hitTest(scene.items[0], [150, 120], 0)).toBe(false);
  });

  it("is erased like any other item", () => {
    const scene = new Scene();
    addText(scene);
    scene.beginErase();
    scene.eraseAt([150, 120], 4);
    scene.endErase();
    expect(scene.items).toHaveLength(0);
  });

  it("keeps two screens identical through text ops", () => {
    const ops: SceneOp[] = [
      { op: "text", at: [10, 10], text: "안녕하세요", style, box },
      { op: "text-edit", id: 1, text: "안녕", box: { width: 60, height: 45 } },
    ];
    const local = new Scene();
    const remote = new Scene();
    for (const op of ops) {
      applyOp(local, op);
      applyOp(remote, op);
    }
    expect(remote.items).toEqual(local.items);
    expect(local.items[0]).toMatchObject({ text: "안녕", width: 60 });
  });
});
