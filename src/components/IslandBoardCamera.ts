import { useBoardPan } from "./BoardPan";
import { useRef, useState } from "react";
import type { PointerEvent } from "react";
import type { GridPoint } from "../shared/maps";

type Bounds = [left: number, top: number, width: number, height: number];
const clamp = (value: number, limit: number) => Math.min(limit, Math.max(-limit, value));

function fingers(points: Map<number, GridPoint>) {
  const [a, b] = points.values();
  return { x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2, span: Math.max(8, Math.hypot(a[0] - b[0], a[1] - b[1])) };
}

export function useBoardCamera(bounds: Bounds, interactive: boolean) {
  const pan = useBoardPan();
  const svg = useRef<SVGSVGElement>(null);
  const camera = useRef({ zoom: 1, dx: 0, dy: 0 });
  const gesture = useRef({ points: new Map<number, GridPoint>(), moved: false, start: [0, 0] as GridPoint });
  const [zoom, setZoom] = useState(1);

  // Moving the viewBox keeps the tiles, pieces and hit areas in one coordinate
  // system. Only update the React controls once a gesture ends.
  function position(next: number, dx: number, dy: number, dragging = false) {
    const [left, top, width, height] = bounds;
    const spanX = width / next;
    const spanY = height / next;
    const limitX = (width - spanX) / 2;
    const limitY = (height - spanY) / 2;
    camera.current = { zoom: next, dx: dragging ? dx : clamp(dx, limitX), dy: dragging ? dy : clamp(dy, limitY) };
    svg.current?.setAttribute("viewBox", [left + limitX + camera.current.dx, top + limitY + camera.current.dy, spanX, spanY].join(" "));
    svg.current?.classList.toggle("island-svg--zoomed", next > 1);
  }
  function changeZoom(value: number) {
    pan.stop();
    const next = Math.min(3, Math.max(1, value));
    position(next, camera.current.dx, camera.current.dy);
    setZoom(next);
  }
  function down(event: PointerEvent<SVGSVGElement>) {
    if (!interactive || event.button !== 0) return;
    const g = gesture.current;
    const point: GridPoint = [event.clientX, event.clientY];
    const interrupted = pan.stop();
    if (!g.points.size) {
      g.start = point;
      g.moved = interrupted;
    } else {
      g.moved = true;
      for (const id of g.points.keys()) event.currentTarget.setPointerCapture(id);
      event.currentTarget.setPointerCapture(event.pointerId);
    }
    g.points.set(event.pointerId, point);
  }
  function move(event: PointerEvent<SVGSVGElement>) {
    const g = gesture.current;
    const previous = g.points.get(event.pointerId);
    if (!previous) return;
    const point: GridPoint = [event.clientX, event.clientY];
    const current = camera.current;
    if (g.points.size >= 2) {
      const matrix = event.currentTarget.getScreenCTM();
      if (!matrix) return;
      const before = fingers(g.points);
      g.points.set(event.pointerId, point);
      const after = fingers(g.points);
      const next = Math.max(1, Math.min(3, current.zoom * after.span / before.span));
      const rect = event.currentTarget.getBoundingClientRect();
      const cx = rect.left + rect.width / 2, cy = rect.top + rect.height / 2;
      const scale = matrix.a * next / current.zoom;
      position(next,
        current.dx + (before.x - cx) / matrix.a - (after.x - cx) / scale,
        current.dy + (before.y - cy) / matrix.a - (after.y - cy) / scale);
    } else {
      g.points.set(event.pointerId, point);
      if (!g.moved && Math.hypot(point[0] - g.start[0], point[1] - g.start[1]) < 6) return;
      const from = g.moved ? previous : g.start;
      g.moved = true;
      event.currentTarget.setPointerCapture(event.pointerId);
      pan.move(point[0] - from[0], point[1] - from[1], event, () => {
        const scale = event.currentTarget.getScreenCTM()?.a || 1;
        const limit = (1 - 1 / current.zoom) * scale / 2;
        return {
          x: -current.dx * scale, y: -current.dy * scale,
          limitX: bounds[2] * limit, limitY: bounds[3] * limit,
          draw: (x, y) => position(current.zoom, -x / scale, -y / scale, true),
        };
      });
    }
  }
  function release(event: PointerEvent<SVGSVGElement>) {
    const g = gesture.current;
    if (!g.points.delete(event.pointerId)) return;
    if (event.type !== "pointerup") {
      g.moved = true;
      pan.stop();
    } else if (!g.points.size) pan.release(event.timeStamp);
    if (!g.points.size) setZoom(camera.current.zoom);
  }
  return { svg, zoom, changeZoom, gesture, handlers: {
    onPointerDown: down, onPointerMove: move, onPointerUp: release, onPointerCancel: release,
    onPointerLeave: (event: PointerEvent<SVGSVGElement>) => {
      if (!event.currentTarget.hasPointerCapture(event.pointerId)) release(event);
    },
  } };
}
