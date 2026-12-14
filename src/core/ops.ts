import type { Scene } from "./scene";
import type { FreehandTool, InputPoint, Point, ShapeTool } from "./types";

interface Box {
  width: number;
  height: number;
}

interface Style {
  color: string;
  size: number;
}

/**
 * One change to the scene. Every screen has its own overlay window with its own copy of the
 * scene; the window that receives the pointer applies each op locally and sends it to the
 * others, which apply the same ops in the same order and so end up with the same drawing.
 */
export type SceneOp =
  | { op: "stroke"; tool: FreehandTool; point: InputPoint; style: Style; simulatePressure: boolean }
  | { op: "shape"; tool: ShapeTool; point: Point; style: Style }
  | { op: "extend"; points: InputPoint[] }
  | { op: "end" }
  | { op: "cancel" }
  | { op: "erase-begin" }
  | { op: "erase"; point: Point; radius: number }
  | { op: "erase-end" }
  | { op: "select"; ids: number[] }
  | { op: "move-begin"; ids: number[] }
  | { op: "move"; dx: number; dy: number }
  | { op: "move-end" }
  | { op: "delete"; ids: number[] }
  | { op: "text"; at: Point; text: string; style: Style; box: Box }
  | { op: "text-edit"; id: number; text: string; box: Box };

/** Applies an op and reports whether anything visible may have changed. */
export function applyOp(scene: Scene, op: SceneOp): boolean {
  switch (op.op) {
    case "stroke":
      scene.beginStroke(op.tool, op.point, op.style, op.simulatePressure);
      return true;
    case "shape":
      scene.beginShape(op.tool, op.point, op.style);
      return true;
    case "extend":
      for (const point of op.points) scene.extend(point);
      return op.points.length > 0;
    case "end":
      scene.endItem();
      return true;
    case "cancel":
      scene.cancelItem();
      return true;
    case "erase-begin":
      scene.beginErase();
      return false;
    case "erase":
      return scene.eraseAt(op.point, op.radius);
    case "erase-end":
      scene.endErase();
      return false;
    case "select":
      scene.select(op.ids);
      return true;
    case "move-begin":
      scene.beginMove(op.ids);
      return false;
    case "move":
      return scene.moveTo(op.dx, op.dy);
    case "move-end":
      scene.endMove();
      return true;
    case "delete":
      return scene.deleteItems(op.ids);
    case "text":
      scene.addText(op.at, op.text, op.style, op.box);
      return true;
    case "text-edit":
      return scene.editText(op.id, op.text, op.box);
  }
}
