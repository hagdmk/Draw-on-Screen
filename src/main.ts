import { constrainEnd, rectContains, rectFromPoints, topItemAt, touchesRect, unionBounds, type Rect } from "./core/geometry";
import { applyOp, type SceneOp } from "./core/ops";
import { measureText, renderScene, textFont } from "./core/render";
import { Scene } from "./core/scene";
import {
  RAINBOW,
  TEXT_LINE_HEIGHT,
  isFreehandTool,
  isShapeTool,
  textFontSize,
  type InputPoint,
  type Point,
  type TextItem,
  type ToolState,
} from "./core/types";
import {
  getDrawMode,
  getOverlayGeometry,
  inDesktopApp,
  onCommand,
  onDrawModeChange,
  onOverlayGeometry,
  onSceneOps,
  onSceneRequest,
  onSceneSnapshot,
  onToolState,
  requestScene,
  requestToolState,
  sendSceneOps,
  setTextEditing,
  type Command,
  type OverlayGeometry,
} from "./desktop/bridge";
import { loadToolState } from "./toolState";

const canvas = document.querySelector<HTMLCanvasElement>("#board")!;
const hud = document.querySelector<HTMLDivElement>("#hud")!;
// The selection frame and the drag-select box are plain elements over the canvas, so they
// cost no canvas memory and never end up in a saved image.
const selectionBox = document.createElement("div");
selectionBox.id = "selection";
selectionBox.hidden = true;
const marqueeBox = document.createElement("div");
marqueeBox.id = "marquee";
marqueeBox.hidden = true;
canvas.after(selectionBox, marqueeBox);
const ctx = canvas.getContext("2d")!;

const scene = new Scene();
let tool: ToolState = loadToolState();
let drawing = false;
let erasing = false;
/**
 * What the select tool is doing with the pointer: dragging the selection from `from`, or
 * drawing a selection box from `from` (adding to the earlier selection `base` with Shift).
 */
let selectGesture:
  | { kind: "move"; from: Point }
  | { kind: "box"; from: Point; base: number[] }
  | null = null;
/**
 * The text box open in this window: typing goes into a real <textarea> (so the system keyboard,
 * Korean and other input methods, and the tablet's on-screen keyboard all work), and becomes a
 * text item when it closes. `editId` is the text item being changed, hidden while it is edited.
 */
let textEditor: {
  el: HTMLTextAreaElement;
  at: Point;
  size: number;
  color: string;
  editId: number | null;
} | null = null;
/** The pointer drawing in this window. The other overlays share the scene but not the gesture. */
let gesturePointer: number | null = null;
/** Set once a pen (Apple Pencil, S Pen) draws; from then on touches are a resting palm. */
let penSeen = false;
let frameRequested = false;
// There is one overlay per screen. Items are stored in desktop coordinates, so a stroke that
// crosses from one screen to the next lines up on both.
let geometry: OverlayGeometry = { x: 0, y: 0, k: 1 };

function requestRender(): void {
  if (frameRequested) return;
  frameRequested = true;
  requestAnimationFrame(() => {
    frameRequested = false;
    renderScene(ctx, scene.items, scene.activeItem, textEditor?.editId ?? null);
    placeSelectionBox();
  });
}

/** Places an element over a box given in desktop coordinates. */
function placeBox(el: HTMLElement, box: Rect | null): void {
  el.hidden = !box;
  if (!box) return;
  el.style.left = `${(box.minX - geometry.x) / geometry.k}px`;
  el.style.top = `${(box.minY - geometry.y) / geometry.k}px`;
  el.style.width = `${(box.maxX - box.minX) / geometry.k}px`;
  el.style.height = `${(box.maxY - box.minY) / geometry.k}px`;
}

function placeSelectionBox(): void {
  placeBox(selectionBox, unionBounds(scene.selection));
}

/**
 * Matches the canvas backing store to the display's pixel density so lines stay sharp, and maps
 * desktop coordinates onto this screen.
 */
function resizeCanvas(): void {
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(window.innerWidth * dpr);
  canvas.height = Math.round(window.innerHeight * dpr);
  const scale = dpr / geometry.k;
  ctx.setTransform(scale, 0, 0, scale, -geometry.x * scale, -geometry.y * scale);
  requestRender();
}

/** Applies changes made here and shares them with the other screens. */
function apply(...ops: SceneOp[]): void {
  for (const op of ops) applyOp(scene, op);
  void sendSceneOps(ops);
  requestRender();
}

function applyDrawMode(on: boolean): void {
  closeTextEditor();
  drawing = on;
  document.body.classList.toggle("drawing", on);
  hud.hidden = !on;
  // Every overlay gets this event, so each one drops the unfinished item on its own.
  scene.cancelItem();
  if (erasing) apply({ op: "erase-end" });
  erasing = false;
  endSelectGesture();
  // The selection belongs to this drawing session; leaving drawing mode lets go of it.
  if (!on) scene.select([]);
  gesturePointer = null;
  requestRender();
}

function applyToolState(state: ToolState): void {
  if (state.tool !== "text") closeTextEditor();
  tool = state;
  document.body.dataset.tool = state.tool;
  // Every overlay gets the new tool, so each one drops the selection on its own.
  if (state.tool !== "select" && scene.selection.length > 0) {
    endSelectGesture();
    scene.select([]);
    requestRender();
  }
}

function runCommand(command: Command): void {
  // Every overlay runs commands itself, and the selection is shared, so all of them agree.
  const selected = scene.selection.map((item) => item.id);
  if (command === "undo") scene.undo();
  else if (command === "redo") scene.redo();
  else if (command === "clear") scene.clear();
  else if (selected.length > 0) scene.deleteItems(selected);
  // Delete with nothing selected clears everything, as it did before there was a select tool.
  else if (command === "delete") scene.clear();
  requestRender();
}

/**
 * Converts a pointer position to desktop coordinates. In "single" screen mode the point is
 * kept on this screen, so a stroke stops at the screen edge instead of crossing over.
 */
function toDesktop(event: PointerEvent): Point {
  let { clientX: x, clientY: y } = event;
  if (tool.screens === "single") {
    x = Math.min(Math.max(x, 0), window.innerWidth);
    y = Math.min(Math.max(y, 0), window.innerHeight);
  }
  return [geometry.x + x * geometry.k, geometry.y + y * geometry.k];
}

function toPoint(event: PointerEvent): InputPoint {
  // Mouse reports a constant 0.5, so only pens get real pressure.
  const pressure = event.pointerType === "pen" ? event.pressure : 0.5;
  return [...toDesktop(event), pressure];
}

// Thickness is chosen in CSS pixels; scaling it to desktop units keeps it looking as chosen on
// this screen even when screens use different scaling.
function strokeSize(): number {
  return tool.size * geometry.k;
}

function eraserRadius(): number {
  return Math.max(tool.size * 1.5, 8) * geometry.k;
}

/** How close a click must be to a line to pick it; fingers get more room than a mouse or pen. */
function pickRadius(event: PointerEvent): number {
  return (event.pointerType === "touch" ? 14 : 6) * geometry.k;
}

function selectedIds(): number[] {
  return scene.selection.map((item) => item.id);
}

function startSelectGesture(event: PointerEvent): void {
  const point = toDesktop(event);
  const hit = topItemAt(scene.items, point, pickRadius(event));
  const ids = selectedIds();
  if (event.shiftKey && hit) {
    // Shift-click adds an item to the selection or takes it out.
    apply({ op: "select", ids: ids.includes(hit.id) ? ids.filter((id) => id !== hit.id) : [...ids, hit.id] });
    return;
  }
  const box = unionBounds(scene.selection);
  if (hit || (box && rectContains(box, point))) {
    // Dragging an item that isn't selected picks just that one and moves it straight away.
    const moving = hit && !ids.includes(hit.id) ? [hit.id] : ids;
    apply({ op: "select", ids: moving }, { op: "move-begin", ids: moving });
    selectGesture = { kind: "move", from: point };
    return;
  }
  const base = event.shiftKey ? ids : [];
  if (!event.shiftKey && ids.length > 0) apply({ op: "select", ids: [] });
  selectGesture = { kind: "box", from: point, base };
}

function continueSelectGesture(event: PointerEvent): void {
  if (!selectGesture) return;
  const point = toDesktop(event);
  const dx = point[0] - selectGesture.from[0];
  const dy = point[1] - selectGesture.from[1];
  if (selectGesture.kind === "move") {
    apply({ op: "move", dx, dy });
    return;
  }
  const box = rectFromPoints(selectGesture.from, point);
  placeBox(marqueeBox, box);
  // Everything the box touches is picked while dragging, so the choice shows before letting go.
  const picked = scene.items.filter((item) => touchesRect(item, box)).map((item) => item.id);
  const ids = [...new Set([...selectGesture.base, ...picked])];
  const current = selectedIds();
  if (ids.length !== current.length || ids.some((id, i) => id !== current[i])) apply({ op: "select", ids });
}

function endSelectGesture(): void {
  if (selectGesture?.kind === "move") apply({ op: "move-end" });
  selectGesture = null;
  marqueeBox.hidden = true;
}

/** Sizes the text box to fit what is typed, using the same measurement the drawing uses. */
function fitTextEditor(): void {
  if (!textEditor) return;
  const { el, size } = textEditor;
  const box = measureText(ctx, el.value || " ", size);
  // Room for the caret at the end of a line.
  el.style.width = `${box.width / geometry.k + size / geometry.k / 2}px`;
  el.style.height = `${box.height / geometry.k}px`;
}

/** Opens a text box at `at` (desktop coordinates), empty or holding an existing text item. */
function openTextEditor(at: Point, existing: TextItem | null): void {
  const size = existing?.size ?? textFontSize(tool.size) * geometry.k;
  const color = existing?.color ?? tool.color;
  const el = document.createElement("textarea");
  el.className = "text-box";
  el.wrap = "off";
  el.spellcheck = false;
  el.setAttribute("autocapitalize", "off");
  el.value = existing?.text ?? "";
  el.style.left = `${(at[0] - geometry.x) / geometry.k}px`;
  el.style.top = `${(at[1] - geometry.y) / geometry.k}px`;
  el.style.font = textFont(size / geometry.k);
  el.style.lineHeight = String(TEXT_LINE_HEIGHT);
  if (color === RAINBOW) el.classList.add("rainbow");
  else el.style.color = color;
  document.body.append(el);
  textEditor = { el, at, size, color, editId: existing?.id ?? null };
  fitTextEditor();
  el.addEventListener("input", fitTextEditor);
  el.addEventListener("keydown", (event) => {
    event.stopPropagation();
    // Enter finishes (Shift+Enter starts a new line); Enter that picks a Korean or other
    // input-method candidate is left alone.
    if (event.isComposing || event.keyCode === 229) return;
    if ((event.key === "Enter" && !event.shiftKey) || event.key === "Escape") {
      event.preventDefault();
      closeTextEditor();
    }
  });
  el.addEventListener("blur", () => closeTextEditor());
  el.focus();
  // In the desktop app the overlay can only take the keyboard once the app has let it.
  void setTextEditing(true).then(() => {
    if (textEditor?.el === el) el.focus();
  });
  requestRender();
}

/** Turns what was typed into a text item (or a change to one) and closes the text box. */
function closeTextEditor(): void {
  const editor = textEditor;
  if (!editor) return;
  textEditor = null;
  const text = editor.el.value.replace(/\s+$/, "");
  const box = measureText(ctx, text, editor.size);
  if (editor.editId !== null) apply({ op: "text-edit", id: editor.editId, text, box });
  else if (text.trim() !== "") apply({ op: "text", at: editor.at, text, style: { color: editor.color, size: editor.size }, box });
  editor.el.remove();
  void setTextEditing(false);
  requestRender();
}

/** With the text tool, a click opens a text box there, or edits the text under the pointer. */
function startText(event: PointerEvent): void {
  // Keeps the click from taking focus away from a text box that is open.
  event.preventDefault();
  if (textEditor) {
    closeTextEditor();
    return;
  }
  const point = toDesktop(event);
  const hit = topItemAt(scene.items.filter((item) => item.kind === "text"), point, 0);
  if (hit?.kind === "text") {
    const [dx, dy] = hit.offset ?? [0, 0];
    openTextEditor([hit.at[0] + dx, hit.at[1] + dy], hit);
  } else {
    openTextEditor(point, null);
  }
}

/** With the select tool, shows a move cursor over anything that can be dragged. */
function updateHoverCursor(event: PointerEvent): void {
  if (tool.tool !== "select" || event.pointerType === "touch") return;
  const point = toDesktop(event);
  const box = unionBounds(scene.selection);
  const over = (box && rectContains(box, point)) || topItemAt(scene.items, point, pickRadius(event));
  canvas.style.cursor = over ? "move" : "";
}

canvas.addEventListener("pointerdown", (event) => {
  if (!drawing || event.button !== 0 || gesturePointer !== null) return;
  if (event.pointerType === "pen") penSeen = true;
  else if (event.pointerType === "touch" && penSeen) return;
  if (tool.tool === "text") {
    startText(event);
    return;
  }
  // Capture keeps the stroke coming to this window when the pointer moves onto another screen.
  canvas.setPointerCapture(event.pointerId);
  gesturePointer = event.pointerId;
  const point = toPoint(event);
  const style = { color: tool.color, size: strokeSize() };
  if (tool.tool === "select") {
    startSelectGesture(event);
  } else if (tool.tool === "eraser") {
    erasing = true;
    apply({ op: "erase-begin" }, { op: "erase", point: [point[0], point[1]], radius: eraserRadius() });
  } else if (isFreehandTool(tool.tool)) {
    apply({ op: "stroke", tool: tool.tool, point, style, simulatePressure: event.pointerType !== "pen" });
  } else if (isShapeTool(tool.tool)) {
    apply({ op: "shape", tool: tool.tool, point: [point[0], point[1]], style });
  }
});

canvas.addEventListener("pointermove", (event) => {
  if (gesturePointer === null && drawing) updateHoverCursor(event);
  if (event.pointerId !== gesturePointer) return;
  if (selectGesture) {
    continueSelectGesture(event);
    return;
  }
  if (erasing) {
    apply({ op: "erase", point: toDesktop(event), radius: eraserRadius() });
    return;
  }
  const active = scene.activeItem;
  if (!active) return;
  if (active.kind === "shape") {
    let end = toDesktop(event);
    if (event.shiftKey) end = constrainEnd(active.tool, active.start, end);
    apply({ op: "extend", points: [[end[0], end[1], 0.5]] });
  } else {
    // Coalesced events keep fast strokes smooth on high-rate pens and mice.
    const samples = event.getCoalescedEvents?.() ?? [event];
    apply({ op: "extend", points: samples.map(toPoint) });
  }
});

const finishGesture = (event: PointerEvent) => {
  if (event.pointerId !== gesturePointer) return;
  gesturePointer = null;
  if (selectGesture) {
    endSelectGesture();
  } else if (erasing) {
    erasing = false;
    apply({ op: "erase-end" });
  } else if (scene.activeItem) {
    apply({ op: "end" });
  }
};
canvas.addEventListener("pointerup", finishGesture);
canvas.addEventListener("pointercancel", finishGesture);

// In the desktop app these keys arrive as global shortcuts (the overlay never takes focus).
// The listener below covers the browser-only dev mode.
if (!inDesktopApp) {
  window.addEventListener("keydown", (event) => {
    if (event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLInputElement) return;
    const mod = event.ctrlKey || event.metaKey;
    if (mod && event.key.toLowerCase() === "z") runCommand(event.shiftKey ? "redo" : "undo");
    else if (mod && event.key.toLowerCase() === "y") runCommand("redo");
    else if (event.key === "Delete") runCommand("delete");
    else if (event.key === "Backspace") runCommand("delete-selection");
  });
}

window.addEventListener("resize", resizeCanvas);
resizeCanvas();
applyToolState(tool);
function applyGeometry(next: OverlayGeometry): void {
  geometry = next;
  resizeCanvas();
}
void getOverlayGeometry().then(applyGeometry);
// Screens can be plugged in, unplugged or rearranged while the app runs; the window itself is
// moved and resized by the Rust side, which then sends its new place in desktop coordinates.
void onOverlayGeometry(applyGeometry);

// An overlay opened for a screen plugged in later takes the drawing from the primary overlay.
// Only the first answer counts; ops that arrive before it are applied as usual, then replaced.
let sceneReceived = false;
void onSceneSnapshot((snapshot) => {
  if (sceneReceived) return;
  sceneReceived = true;
  scene.restore(snapshot);
  requestRender();
}).then(requestScene);
void onSceneRequest(() => scene.snapshot());

void onSceneOps((ops) => {
  let changed = false;
  for (const op of ops) changed = applyOp(scene, op) || changed;
  if (changed) requestRender();
});

void onToolState(applyToolState);
void onCommand(runCommand);
void onDrawModeChange(applyDrawMode);
void getDrawMode().then(applyDrawMode);
void requestToolState();
