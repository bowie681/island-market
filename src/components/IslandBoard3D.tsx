import { useBoardPan } from "./BoardPan";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties, ReactNode, PointerEvent as ReactPointerEvent } from "react";
import * as THREE from "three";
import { SEAT_STYLES } from "../shared/model";
import { disposeIslandModels, loadIslandAnchors, loadIslandModels } from "./IslandBoard3DModels";
import type { IslandModels } from "./IslandBoard3DModels";
import { createIslandBoardScene, probabilityDots, targetsAt } from "./IslandBoard3DScene";
import type { BoardDisplay, BoardMark, IslandBoardScene, PickTarget, ScreenPoint } from "./IslandBoard3DScene";
import "./IslandBoard3D.css";
import { BoardResetButton } from "./BoardResetButton";

export interface IslandBoard3DProps {
  map: {
    id: string;
    tiles: readonly { id: string; q: number; r: number; terrain: string; number: number | null }[];
    ports: readonly { tileId: string; side: number; resource: string | null; ratio: number; vertexIds: readonly string[] }[];
  };
  toolbar?: ReactNode;
  piece?: import("./useTableFeedback").PieceArrival;
  producing?: string[];
  buildings: Readonly<Record<string, { seat: number; kind: "settlement" | "city" }>>;
  roads: Readonly<Record<string, number>>;
  robberTileId: string;
  choices?: { vertices?: readonly string[]; edges?: readonly string[]; tiles?: readonly string[] };
  onPick?: (kind: "vertex" | "edge" | "tile", id: string) => void;
  onFailure: () => void;
}

interface Runtime {
  board: IslandBoardScene;
  display: BoardDisplay;
  draw: () => void;
  cameraChanged: () => void;
  refreshOverlays: () => void;
  update: (props: IslandBoard3DProps) => void;
}

function localPoint(event: { clientX: number; clientY: number }, element: HTMLDivElement): ScreenPoint {
  const rect = element.getBoundingClientRect();
  return { x: event.clientX - rect.left - element.clientLeft, y: event.clientY - rect.top - element.clientTop };
}

function pinch(points: Map<number, ScreenPoint>) {
  const [a, b] = points.values();
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, span: Math.max(12, Math.hypot(a.x - b.x, a.y - b.y)) };
}

function projectOverlays(runtime: Runtime, layer: HTMLDivElement) {
  const { view, fullView } = runtime.board;
  layer.style.setProperty("--island-overlay-scale", String(1 / view.magnification));
  const items = new Map([...runtime.display.marks, ...runtime.display.targets].map((item) => [item.key, item]));
  layer.style.setProperty("--island-token-size", `${Math.round(THREE.MathUtils.clamp(view.scale * 0.43, 19, 47))}px`);
  layer.style.setProperty("--island-seat-size", `${Math.round(THREE.MathUtils.clamp(view.scale * 0.30, 11, 21))}px`);
  for (const element of layer.children) {
    if (!(element instanceof HTMLElement)) continue;
    const item = element.dataset.islandPosition && items.get(element.dataset.islandPosition);
    if (!item) continue;
    const { x, y } = fullView.project(item.point);
    element.style.transform = `translate(${x}px, ${y}px) translate(-50%, -50%) scale(var(--island-overlay-scale))`;
    element.style.visibility = x >= 0 && x <= view.width && y >= 0 && y <= view.height ? "visible" : "hidden";
    if (item.kind === "edge") {
      const [a, b] = item.points.map((point) => fullView.project(point));
      element.style.setProperty("--island-edge-angle", `${Math.atan2(b.y - a.y, b.x - a.x)}rad`);
    }
  }
}

function Marker({ mark, producing }: { mark: BoardMark; producing?: string[] }) {
  const attributes = {
    "aria-label": mark.label, "data-island-position": mark.key, role: "img",
    className: `island-board3d__mark island-board3d__mark--${mark.kind}`,
  };
  if (mark.kind === "number") {
    return <span {...attributes} data-producing={producing?.includes(mark.key.slice("number:".length)) || undefined} data-hot={mark.number === 6 || mark.number === 8}>
      <strong>{mark.number}</strong>
      <span className="island-board3d__pips" aria-hidden="true">
        {Array.from({ length: probabilityDots(mark.number) }, (_, index) => <i key={index} />)}
      </span>
    </span>;
  }
  if (mark.kind === "port") {
    return <span {...attributes}>
      {mark.resource && <img src={`/assets/island/svg/resources/${mark.resource}.svg`} alt="" />}
      <b>{mark.ratio}∶1</b>
    </span>;
  }
  if (mark.kind === "seat") {
    const seat = SEAT_STYLES[mark.seat];
    const style = { "--island-seat-color": seat.color } as CSSProperties;
    return <span {...attributes} style={style} data-seat-id={mark.seat} data-piece={mark.piece}>{seat.symbol}</span>;
  }
  return <span {...attributes} />;
}

export default function IslandBoard3D(props: IslandBoard3DProps) {
  const { map, buildings, roads, robberTileId, choices, onPick } = props;
  const canPick = Boolean(onPick);
  const stage = useRef<HTMLDivElement>(null);
  const canvasHost = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const runtime = useRef<Runtime | null>(null);
  const latest = useRef(props);
  const pan = useBoardPan();
  const gesture = useRef({ points: new Map<number, ScreenPoint>(), dragged: false, start: { x: 0, y: 0 } });
  const [status, setStatus] = useState<"loading" | "ready" | "failed">("loading");
  const [display, setDisplay] = useState<BoardDisplay | null>(null);
  const menuPressed = useRef(false);
  const [alternatives, setAlternatives] = useState<{ keys: string[]; above: boolean } | null>(null);

  useLayoutEffect(() => { latest.current = props; }, [props]);

  useEffect(() => {
    const viewport = stage.current!;
    const host = canvasHost.current!;
    const controller = new AbortController();
    let renderer: THREE.WebGLRenderer | undefined;
    let observer: ResizeObserver | undefined;
    let board: IslandBoardScene | undefined;
    let models: IslandModels | undefined;
    let frame = 0;
    let stopped = false;
    let dpr = 0;
    let sceneDirty = true;
    let overlaysDirty = true;
    let detailZoom = 1;
    let detailTimer = 0;
    setStatus("loading");
    setDisplay(null);
    setAlternatives(null);

    function release() {
      if (stopped) return;
      stopped = true;
      pan.stop();
      controller.abort();
      cancelAnimationFrame(frame);
      window.clearTimeout(detailTimer);
      observer?.disconnect();
      viewport.removeEventListener("wheel", wheel);
      const canvas = renderer?.domElement;
      canvas?.removeEventListener("webglcontextlost", failed);
      runtime.current = null;
      gesture.current.points.clear();
      board?.dispose();
      if (models) disposeIslandModels(models.values());
      renderer?.dispose();
      renderer?.forceContextLoss();
      canvas?.remove();
    }

    function failed() {
      if (stopped) return;
      release();
      setStatus("failed");
      setDisplay(null);
      latest.current.onFailure();
    }

    function draw() {
      if (stopped || frame || !runtime.current) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const current = runtime.current;
        if (!renderer || !current || !layer.current) return;
        const { clientWidth: width, clientHeight: height } = viewport;
        if (!width || !height) return;
        try {
          const { view, fullView } = current.board;
          const resized = width !== view.width || height !== view.height;
          if (resized) {
            view.resize(width, height);
            fullView.resize(width, height);
            detailZoom = view.magnification;
            overlaysDirty = true;
          }
          // Keep labels and picking at native resolution. Render the whole island once, then let
          // the compositor move it during gestures. Refine the texture only after the camera rests.
          const pixelRatio = Math.min(Math.min(window.devicePixelRatio || 1, 1.75) * detailZoom,
            3, Math.sqrt(2_000_000 / (width * height)));
          if (resized || pixelRatio !== dpr) {
            renderer.setPixelRatio(pixelRatio);
            renderer.setSize(width, height, false);
            dpr = pixelRatio;
            sceneDirty = true;
          }
          host.style.transform = layer.current.style.transform = view.canvasTransform;
          const moving = current.board.animatePiece(performance.now());
          if (sceneDirty || moving) renderer.render(current.board.scene, fullView.camera);
          sceneDirty = moving;
          if (moving) draw();
          if (overlaysDirty) {
            projectOverlays(current, layer.current);
            overlaysDirty = false;
          }
        } catch {
          failed();
        }
      });
    }

    function cameraChanged() {
      viewport.dataset.zoomed = String((runtime.current?.board.view.magnification ?? 1) > 1);
      draw();
      window.clearTimeout(detailTimer);
      detailTimer = window.setTimeout(() => {
        const current = runtime.current;
        if (!current) return;
        const zoom = current.board.view.magnification;
        detailZoom = zoom >= 2 ? 2 : zoom >= 1.35 ? 1.5 : 1;
        overlaysDirty = true;
        draw();
      }, 180);
    }

    function wheel(event: WheelEvent) {
      const current = runtime.current;
      if (!current || (!event.ctrlKey && !event.metaKey)) return;
      event.preventDefault();
      pan.stop();
      setAlternatives(null);
      const factor = Math.exp(-Math.max(-100, Math.min(100, event.deltaY)) * 0.011);
      current.board.view.zoomAt(factor, localPoint(event, viewport));
      cameraChanged();
    }

    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "low-power" });
      renderer.shadowMap.enabled = true;
      renderer.shadowMap.type = THREE.PCFShadowMap;
      renderer.shadowMap.autoUpdate = false;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.08;
      renderer.domElement.setAttribute("aria-hidden", "true");
      renderer.domElement.addEventListener("webglcontextlost", failed);
      host.append(renderer.domElement);
      observer = new ResizeObserver(draw);
      observer.observe(viewport);
      viewport.addEventListener("wheel", wheel, { passive: false });
    } catch {
      failed();
      return release;
    }

    const signal = controller.signal;
    const loadingModels = loadIslandModels(signal).then((loaded) => {
      if (stopped) disposeIslandModels(loaded.values());
      else models = loaded;
      return loaded;
    });
    void Promise.all([loadingModels, loadIslandAnchors(signal)]).then(([loaded, anchors]) => {
      if (stopped) return;
      board = createIslandBoardScene(latest.current.map, loaded, anchors);
      const current: Runtime = {
        board, draw, cameraChanged, display: { marks: [], targets: [] },
        refreshOverlays() { overlaysDirty = true; draw(); },
        update(next) {
          try {
            current.display = current.board.setState(next);
            sceneDirty = true;
            renderer!.shadowMap.needsUpdate = true;
            setDisplay(current.display);
            draw();
          } catch {
            failed();
          }
        },
      };
      runtime.current = current;
      setStatus("ready");
      current.update(latest.current);
    }).catch(failed);

    return release;
  }, [map.id, map.ports, map.tiles, pan]);

  useLayoutEffect(() => {
    runtime.current?.update(latest.current);
    setAlternatives(null);
  }, [buildings, roads, robberTileId, props.piece, choices?.vertices, choices?.edges, choices?.tiles, canPick]);

  useLayoutEffect(() => { runtime.current?.refreshOverlays(); }, [display, alternatives]);

  function choose(target: PickTarget) {
    if (!runtime.current?.display.targets.some((candidate) => candidate.key === target.key)) return;
    setAlternatives(null);
    latest.current.onPick?.(target.kind, target.id);
  }

  function pointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (!runtime.current || event.button !== 0) return;
    const { current } = gesture;
    const point = localPoint(event, event.currentTarget);
    const interrupted = pan.stop();
    if (!current.points.size) {
      current.start = point;
      current.dragged = interrupted;
      setAlternatives(null);
    } else {
      current.dragged = true;
    }
    menuPressed.current = false;
    current.points.set(event.pointerId, point);
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function pointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const board = runtime.current;
    const { current } = gesture;
    const previous = current.points.get(event.pointerId);
    if (!board || !previous) return;
    const point = localPoint(event, event.currentTarget);
    const { view } = board.board;
    if (current.points.size > 1) {
      const before = pinch(current.points);
      current.points.set(event.pointerId, point);
      const after = pinch(current.points);
      view.zoomAt(after.span / before.span, before);
      view.panBy(after.x - before.x, after.y - before.y);
    } else {
      current.points.set(event.pointerId, point);
      const firstMove = !current.dragged;
      if (firstMove && Math.hypot(point.x - current.start.x, point.y - current.start.y) < 6) return;
      const origin = firstMove ? current.start : previous;
      current.dragged = true;
      pan.move(point.x - origin.x, point.y - origin.y, event, () => ({
        ...view.panBounds,
        draw: (x, y) => {
          view.dragTo(x, y);
          board.cameraChanged();
        },
      }));
      return;
    }
    board.cameraChanged();
  }

  function pointerUp(event: ReactPointerEvent<HTMLDivElement>) {
    const { current } = gesture;
    if (!current.points.delete(event.pointerId) || current.points.size) return;
    if (current.dragged) {
      pan.release(event.timeStamp);
      return;
    }
    const active = runtime.current;
    if (!active) return;
    const view = active.board.view;
    const point = localPoint(event, event.currentTarget);
    if (point.x < 0 || point.x > view.width || point.y < 0 || point.y > view.height) return;
    const nearby = targetsAt(view, active.display.targets, point, event.pointerType !== "mouse");
    if (nearby.length === 1) choose(nearby[0]);
    if (nearby.length > 1) setAlternatives({ keys: nearby.map(({ key }) => key), above: point.y > view.height / 2 });
  }

  function cancelPointer(event: ReactPointerEvent<HTMLDivElement>) {
    if (gesture.current.points.delete(event.pointerId)) pan.stop();
  }

  function zoom(multiplier?: number) {
    pan.stop();
    const active = runtime.current;
    if (!active) return;
    const view = active.board.view;
    if (multiplier) view.zoomAt(multiplier, { x: view.width / 2, y: view.height / 2 });
    else view.reset();
    setAlternatives(null);
    active.cameraChanged();
  }

  const options = alternatives?.keys.flatMap((key) => display?.targets.find((target) => target.key === key) ?? []) ?? [];

  return <section className="island-board3d" aria-label="三维棋盘" aria-busy={status === "loading"} data-status={status}
    onKeyDown={(event) => { if (event.key === "Escape") setAlternatives(null); }}>
    <div className="island-board3d__stage" ref={stage}
      onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerUp={pointerUp}
      onPointerCancel={cancelPointer}
      onLostPointerCapture={(event) => {
        if (event.target === event.currentTarget) cancelPointer(event);
      }}>
      <div className="island-board3d__canvas" ref={canvasHost} />
      <div className="island-board3d__marks" ref={layer}>
        {display?.marks.map((mark) => <Marker key={mark.key} mark={mark} producing={props.producing} />)}
        {display?.targets.map((target) => {
          const option = options.findIndex(({ key }) => key === target.key) + 1;
          return <button key={target.key} type="button" aria-label={target.label} data-island-position={target.key}
            data-pick-kind={target.kind} data-pick-id={target.id} data-numbered={option > 0}
            data-occupied={target.kind === "vertex" && Boolean(buildings[target.id])}
            className={`island-board3d__target island-board3d__target--${target.kind}`}
            onClick={(event) => { if (!event.detail) choose(target); }}>
            {option > 0 ? option : null}
          </button>;
        })}
      </div>
      {status !== "ready" && <p className="island-board3d__notice" role="status">
        {status === "loading" ? "正在摆放三维棋盘…" : "三维棋盘加载失败"}
      </p>}
    </div>
    <div className="board-toolbar island-board3d__toolbar">{props.toolbar}<div className="island-board3d__controls map-zoom" role="group" aria-label="棋盘视角">
      <button type="button" aria-label="缩小棋盘" title="缩小棋盘" disabled={status !== "ready"} onClick={() => zoom(0.76)}>−</button>
      <BoardResetButton disabled={status !== "ready"} onReset={() => zoom()} />
      <button type="button" aria-label="放大棋盘" title="放大棋盘" disabled={status !== "ready"} onClick={() => zoom(1.32)}>+</button>
    </div></div>
    {options.length > 1 && <div className="island-board3d__options" data-above={alternatives?.above} role="group" aria-label="选择落点"
      onPointerDownCapture={() => { menuPressed.current = true; }}
      onClickCapture={(event) => {
        // A mobile browser can retarget the tap that opened this menu onto its first button.
        if (event.detail > 0 && !menuPressed.current) { event.preventDefault(); event.stopPropagation(); }
        menuPressed.current = false;
      }}>
      {options.map((target, index) => <button key={target.key} type="button" onClick={() => choose(target)}>
        <span>{index + 1}</span>{target.label}
      </button>)}
      <button className="island-board3d__cancel" type="button" onClick={() => setAlternatives(null)}>取消</button>
    </div>}
  </section>;
}
