import { Component, lazy, Suspense, useCallback, useId, useMemo, useRef, useState } from "react";
import type { ComponentType, KeyboardEvent, PointerEvent, ReactNode } from "react";
import type { PieceArrival } from "./useTableFeedback";
import { geometry, screenPoint, tileCenter, tileCorners } from "../shared/maps";
import type { GridPoint } from "../shared/maps";
import { RESOURCE_LABEL, SEAT_STYLES } from "../shared/model";
import type { Building, IslandMap, SeatId, Terrain, Tile } from "../shared/model";

export type PickKind = "vertex" | "edge" | "tile";
export interface BoardChoices {
  vertices?: string[];
  edges?: string[];
  tiles?: string[];
}

interface BoardProps {
  piece?: PieceArrival;
  producing?: string[];
  map: IslandMap;
  buildings: Record<string, Building>;
  roads: Record<string, SeatId>;
  robberTileId: string;
  choices?: BoardChoices;
  onPick: (kind: PickKind, id: string) => void;
}
interface Board3DProps extends BoardProps {
  onFailure: () => void;
}
interface BoardModule {
  default?: ComponentType<Board3DProps>;
  IslandBoard3D?: ComponentType<Board3DProps>;
}
const threeModules = import.meta.glob<BoardModule>("./IslandBoard3D.tsx");
const loadThree = threeModules["./IslandBoard3D.tsx"];
const ThreeBoard = loadThree ? lazy(async () => {
  const module = await loadThree();
  const renderer = module.default ?? module.IslandBoard3D;
  if (!renderer) throw new Error("3D renderer not exported");
  return { default: renderer };
}) : null;

class BoardBoundary extends Component<{ children: ReactNode; onFailure: () => void }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch() { this.props.onFailure(); }
  render() { return this.state.failed ? null : this.props.children; }
}

const SVG_ROOT = "/assets/island/svg";
const TILE_SVG: Record<Terrain, string> = {
  wood: "terrain_forest", brick: "terrain_clay", wool: "terrain_pasture",
  grain: "terrain_wheat", ore: "terrain_ore", desert: "terrain_desert",
};
const LAND_LABEL: Record<Terrain, string> = {
  wood: "森林", brick: "丘陵", wool: "牧场", grain: "麦田", ore: "矿山", desert: "沙漠",
};
const LAND_COLOR: Record<Terrain, string> = {
  wood: "#397753", brick: "#bd6745", wool: "#8cac4b", grain: "#e1ae45", ore: "#728e9d", desert: "#e3bd80",
};
const ROBBER_OFFSET: Record<Terrain, GridPoint> = {
  wood: [-0.47, 0.08], brick: [-0.47, 0.27], wool: [0.47, 0.08],
  grain: [0.43, 0.25], ore: [-0.49, 0.04], desert: [0.31, 0.25],
};
const NONE: Record<string, never> = {};

function average(a: GridPoint, b: GridPoint): GridPoint {
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
}
function asPolygon(points: GridPoint[]) {
  return points.map((point) => point.join(",")).join(" ");
}
function labelForTile(tile: Tile) {
  return tile.number === null ? LAND_LABEL[tile.terrain] : `${LAND_LABEL[tile.terrain]} ${tile.number}`;
}
function onActivate(event: KeyboardEvent, pick: () => void) {
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    pick();
  }
}

export function IslandSilhouette({ map }: { map: IslandMap }) {
  const polygons = map.tiles.map((tile) => tileCorners(tile).map(screenPoint));
  const points = polygons.flat();
  const minX = Math.min(...points.map(([x]) => x));
  const minY = Math.min(...points.map(([, y]) => y));
  const maxX = Math.max(...points.map(([x]) => x));
  const maxY = Math.max(...points.map(([, y]) => y));
  return <svg aria-hidden="true" viewBox={`${minX - 0.18} ${minY - 0.18} ${maxX - minX + 0.36} ${maxY - minY + 0.36}`} className="map-silhouette">
    {polygons.map((shape, i) => <polygon key={map.tiles[i].id} points={asPolygon(shape)}
      fill={LAND_COLOR[map.tiles[i].terrain]} stroke="#f9f0d8" strokeWidth=".12" />)}
  </svg>;
}

export function IslandBoard(props: BoardProps & { highlightNumber?: number; allow3D?: boolean }) {
  const [mode, setMode] = useState<"2D" | "3D">("2D");
  const [failure, setFailure] = useState(false);
  const fallback = useCallback(() => {
    setMode("2D");
    setFailure(true);
  }, []);
  const hasThree = Boolean(ThreeBoard) && props.allow3D !== false;
  const modeToggle = hasThree && <div className="board-mode" role="group" aria-label="棋盘视图">
    <button type="button" aria-pressed={mode === "2D"} onClick={() => setMode("2D")}>2D</button>
    <button type="button" aria-pressed={mode === "3D"} onClick={() => { setFailure(false); setMode("3D"); }}>3D</button>
  </div>;
  return <div className="board-content">
    {mode === "3D" && ThreeBoard ? (
      <BoardBoundary onFailure={fallback}>
        <Suspense fallback={<IslandBoardSvg {...props} modeToggle={modeToggle} />}>
          <div className="three-board"><ThreeBoard {...props} onFailure={fallback} /></div>
          <div className="board-toolbar">{modeToggle}</div>
        </Suspense>
      </BoardBoundary>
    ) : <IslandBoardSvg {...props} modeToggle={modeToggle} />}
    {failure && <p className="board-note" role="status">3D 棋盘暂不可用，已回到 2D。</p>}
    <CandidateList {...props} />
  </div>;
}

function IslandBoardSvg({ map, buildings, roads, robberTileId, choices, onPick, piece, producing, highlightNumber, modeToggle, showZoom = true }:
  BoardProps & { highlightNumber?: number; modeToggle?: ReactNode; showZoom?: boolean }) {
  const board = geometry(map);
  const water = useId();
  const coast = useMemo(() => [...board.edges.values()]
    .filter(({ tiles }) => tiles.length === 1)
    .map(({ vertices: [start, end] }) =>
      `M${screenPoint(board.vertices.get(start)!.point)}L${screenPoint(board.vertices.get(end)!.point)}`)
    .join(""), [board]);
  const [zoom, setZoom] = useState(1);
  const [shift, setShift] = useState<GridPoint>([0, 0]);
  const drag = useRef<{ id: number; x: number; y: number; shift: GridPoint; moved: boolean } | null>(null);
  const consumedDrag = useRef(false);
  const bounds = useMemo(() => {
    const points = [...board.vertices.values()].map(({ point }) => screenPoint(point));
    const xs = points.map(([x]) => x);
    const ys = points.map(([, y]) => y);
    const left = Math.min(...xs) - 1.35;
    const top = Math.min(...ys) - 1.3;
    return [left, top, Math.max(...xs) - left + 1.35, Math.max(...ys) - top + 1.3];
  }, [board]);
  const [left, top, width, height] = bounds;
  const visibleWidth = width / zoom;
  const visibleHeight = height / zoom;
  const x = left + (width - visibleWidth) / 2 + shift[0];
  const y = top + (height - visibleHeight) / 2 + shift[1];
  const tileOptions = new Set(choices?.tiles);
  const edgeOptions = new Set(choices?.edges);
  const vertexOptions = new Set(choices?.vertices);
  const pointFor = (id: string) => screenPoint(board.vertices.get(id)!.point);
  const pick = (kind: PickKind, id: string) => {
    if (!consumedDrag.current) onPick(kind, id);
    consumedDrag.current = false;
  };
  function changeZoom(next: number) {
    setZoom(next);
    setShift([0, 0]);
  }
  function down(event: PointerEvent<SVGSVGElement>) {
    consumedDrag.current = false;
    if (zoom === 1 || event.button !== 0) return;
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, shift, moved: false };
  }
  function move(event: PointerEvent<SVGSVGElement>) {
    const start = drag.current;
    if (!start || start.id !== event.pointerId) return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    if (!start.moved && Math.hypot(dx, dy) < 6) return;
    if (!start.moved) {
      start.moved = true;
      event.currentTarget.setPointerCapture(event.pointerId);
    }
    const rect = event.currentTarget.getBoundingClientRect();
    const scale = Math.min(rect.width / visibleWidth, rect.height / visibleHeight);
    const limitX = (width - visibleWidth) / 2 + 0.7;
    const limitY = (height - visibleHeight) / 2 + 0.7;
    setShift([
      Math.max(-limitX, Math.min(limitX, start.shift[0] - dx / scale)),
      Math.max(-limitY, Math.min(limitY, start.shift[1] - dy / scale)),
    ]);
  }
  function release(event: PointerEvent<SVGSVGElement>) {
    if (drag.current?.id !== event.pointerId) return;
    consumedDrag.current = drag.current.moved;
    drag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  }
  return <div className="svg-board">
    <svg className={`island-svg${zoom > 1 ? " island-svg--zoomed" : ""}`}
      viewBox={`${x} ${y} ${visibleWidth} ${visibleHeight}`}
      role="group" aria-label={`${map.name}棋盘`}
      onPointerDown={down} onPointerMove={move} onPointerUp={release} onPointerCancel={release}>
      <defs>
        <linearGradient id={water + "-color"} x2=".78" y2="1">
          <stop stopColor="#2b8cb2" />
          <stop offset="1" stopColor="#104e7a" />
        </linearGradient>
        <pattern id={water} width="1.25" height=".9" patternUnits="userSpaceOnUse">
          <path d="M.2 .44q.17 -.14 .34 0t.34 0" fill="none" stroke="#a2e0fa" strokeOpacity=".24" strokeWidth=".025" />
        </pattern>
      </defs>
      <rect x={left - 3} y={top - 3} width={width + 6} height={height + 6} fill={`url(#${water}-color)`} />
      <rect x={left - 3} y={top - 3} width={width + 6} height={height + 6} fill={`url(#${water})`} />
      <g fill="none" strokeLinecap="round" pointerEvents="none" aria-hidden="true">
        <path d={coast} stroke="#6db9d7" strokeWidth=".48" />
        <path d={coast} stroke="#c4ebdb" strokeWidth=".34" />
        <path d={coast} stroke="#edcf91" strokeWidth=".24" />
      </g>
      {map.tiles.map((tile) => {
        const [cx, cy] = screenPoint(tileCenter(tile));
        const poly = tileCorners(tile).map(screenPoint);
        const isRobber = tile.id === robberTileId;
        const pickable = tileOptions.has(tile.id);
        const number = tile.number;
        const produced = producing?.includes(tile.id) || (number !== null && number === highlightNumber && !isRobber);
        const pips = number === null ? 0 : 6 - Math.abs(number - 7);
        const offset = ROBBER_OFFSET[tile.terrain];
        return <g key={tile.id} data-tile-id={tile.id} data-pickable={pickable || undefined}
          className={pickable ? "pickable tile-choice" : undefined}
          role={pickable ? "button" : undefined} tabIndex={pickable ? 0 : undefined}
          aria-label={pickable ? `移盗贼到${labelForTile(tile)}` : undefined}
          onClick={pickable ? () => pick("tile", tile.id) : undefined}
          onKeyDown={pickable ? (event) => onActivate(event, () => onPick("tile", tile.id)) : undefined}>
          <title>{labelForTile(tile)}{isRobber ? "，盗贼所在" : ""}</title>
          <polygon points={asPolygon(poly)} fill={LAND_COLOR[tile.terrain]} stroke="#32483a" strokeWidth=".055" />
          <image href={`${SVG_ROOT}/board/${TILE_SVG[tile.terrain]}.svg`}
            x={cx - 12 / 11} y={cy - 12 / 11} width={24 / 11} height={24 / 11} pointerEvents="none" />
          {produced && <polygon className="producing-tile" points={asPolygon(poly)} fill="#ffea7a44" stroke="#fee47b" strokeWidth=".074" pointerEvents="none" />}
          {tile.number !== null && <g className="tile-token" pointerEvents="none">
            <circle cx={cx} cy={cy + 0.035} r=".29" fill="#544f35" opacity=".25" />
            <circle cx={cx} cy={cy} r=".28" fill={produced ? "#fff0ad" : "#fff5dd"} stroke="#746347" strokeWidth=".027" />
            <text x={cx} y={cy + 0.034} fill={number === 6 || number === 8 ? "#a13523" : "#283d33"} fontSize=".288" fontWeight="850" textAnchor="middle">{number}</text>
            {Array.from({ length: pips }, (_, i) => (
              <circle key={i} cx={cx + (i - (pips - 1) / 2) * 0.061}
                cy={cy + 0.129} r=".019" fill={number === 6 || number === 8 ? "#a13523" : "#42574c"} />
            ))}
          </g>}
          {isRobber && <g pointerEvents="none">
            <circle cx={cx + offset[0]} cy={cy + offset[1]} r=".244" fill="#fff5dd" stroke="#34352d" strokeWidth=".036" />
            <image href={`${SVG_ROOT}/board/traveler.svg`} width="24" height="24"
              transform={`translate(${cx + offset[0] - 0.225} ${cy + offset[1] - 0.235}) scale(${0.45 / 24})`} />
          </g>}
          {pickable && <polygon className="tile-choice-outline" points={asPolygon(poly)} fill="transparent" stroke="#ffed97" strokeWidth=".04" />}
        </g>;
      })}
      {map.ports.map((port) => {
        const edge = board.edges.get(port.edgeId);
        const tile = board.tiles.get(port.tileId);
        if (!edge || !tile) return null;
        const a = pointFor(edge.vertices[0]);
        const b = pointFor(edge.vertices[1]);
        const middle = average(a, b);
        const center = screenPoint(tileCenter(tile));
        const dx = middle[0] - center[0];
        const dy = middle[1] - center[1];
        const harbor: GridPoint = [middle[0] + dx * 0.72, middle[1] + dy * 0.72];
        const portName = port.resource ? RESOURCE_LABEL[port.resource] : "通用";
        return <g key={port.edgeId} pointerEvents="none">
          <title>{portName}港 {port.ratio}:1</title>
          <path d={`M${a.join(" ")} L${harbor.join(" ")} L${b.join(" ")}`}
            fill="none" stroke="#e7d7ab" strokeWidth=".037" />
          <rect x={harbor[0] - 0.419} y={harbor[1] - 0.198} width=".838" height=".396" rx=".117" fill="#f5e7c4" stroke="#354c40" strokeWidth=".026" />
          {port.resource && <image href={`${SVG_ROOT}/resources/${port.resource}.svg`} width="24" height="24"
            transform={`translate(${harbor[0] - 0.398} ${harbor[1] - 0.17}) scale(${0.34 / 24})`} />}
          <text x={harbor[0] + (port.resource ? 0.11 : 0)} y={harbor[1] + 0.071}
            fontSize=".206" fontWeight="800" textAnchor="middle" fill="#263b35">{port.ratio}:1</text>
        </g>;
      })}
      {[...board.edges.values()].map(({ id, vertices }) => {
        const seat = roads[id];
        const pickable = edgeOptions.has(id);
        if (seat === undefined && !pickable) return null;
        const a = pointFor(vertices[0]);
        const b = pointFor(vertices[1]);
        const mid = average(a, b);
        const line = `M${a.join(" ")} L${b.join(" ")}`;
        const [sx, sy] = [b[0] - a[0], b[1] - a[1]];
        const inset = `M${a[0] + sx * 0.12} ${a[1] + sy * 0.12} L${b[0] - sx * 0.12} ${b[1] - sy * 0.12}`;
        return <g key={id} data-edge-id={id} data-seat-id={seat} data-pickable={pickable || undefined}
          className={pickable ? "pickable edge-choice" : undefined}
          role={pickable ? "button" : undefined} tabIndex={pickable ? 0 : undefined}
          aria-label={pickable ? `在道路位置 ${id.slice(2)} 铺路` : undefined}
          onClick={pickable ? () => pick("edge", id) : undefined}
          onKeyDown={pickable ? (event) => onActivate(event, () => onPick("edge", id)) : undefined}>
          {seat !== undefined && <g className={piece?.id === id ? "arriving-road" : undefined} pointerEvents="none">
            <title>{`${SEAT_STYLES[seat].name}席的道路`}</title>
            <path d={inset} pathLength="1" stroke="#fff1cb" strokeWidth=".17" strokeLinecap="round" />
            <path d={inset} pathLength="1" stroke={SEAT_STYLES[seat].color} strokeWidth=".107" strokeLinecap="round" />
            <text x={mid[0]} y={mid[1] + 0.056} textAnchor="middle" fontSize=".168" stroke="#fff5dd"
              strokeWidth=".042" paintOrder="stroke" fill={SEAT_STYLES[seat].color}>{SEAT_STYLES[seat].symbol}</text>
          </g>}
          {pickable && <>
            <path d={line} stroke="transparent" strokeWidth=".29" fill="none" />
            <path className="edge-selection" d={inset} stroke="#fff2a3" strokeWidth=".106" strokeLinecap="round" pointerEvents="none" />
            <circle cx={mid[0]} cy={mid[1]} r=".102" fill="#795f38" stroke="#ffe68e" strokeWidth=".04" pointerEvents="none" />
          </>}
        </g>;
      })}
      {[...board.vertices.values()].map(({ id, point }) => {
        const structure = buildings[id];
        const pickable = vertexOptions.has(id);
        if (!structure && !pickable) return null;
        const [cx, cy] = screenPoint(point);
        const color = structure ? SEAT_STYLES[structure.seat].color : "#6f5233";
        const symbol = structure ? SEAT_STYLES[structure.seat].symbol : "";
        const silhouette = structure?.kind === "city"
          ? "M-.24 .17V-.07L-.12 -.18 .01 -.07V-.19L.11 -.29 .23 -.18V.17Z"
          : "M-.174 .169V-.043L0 -.23 .174 -.043V.169Z";
        return <g key={id} data-vertex-id={id} data-seat-id={structure?.seat} data-pickable={pickable || undefined}
          className={pickable ? "pickable vertex-choice" : undefined}
          transform={`translate(${cx} ${cy})`} role={pickable ? "button" : undefined}
          tabIndex={pickable ? 0 : undefined} aria-label={pickable ? `${structure ? "升级" : "建村于"}路口 ${id.slice(2)}` : undefined}
          onClick={pickable ? () => pick("vertex", id) : undefined}
          onKeyDown={pickable ? (event) => onActivate(event, () => onPick("vertex", id)) : undefined}>
          {structure && <g className={piece?.id === id ? "arriving-building" : undefined}>
            <title>{`${SEAT_STYLES[structure.seat].name}席的${structure.kind === "city" ? "城市" : "村庄"}`}</title>
            <path d={silhouette} fill={color} stroke="#fff3ce" strokeWidth=".052" strokeLinejoin="round" />
            <text x="0" y=".092" textAnchor="middle" fill="#fff5dd" fontSize=".153" pointerEvents="none">{symbol}</text>
          </g>}
          {pickable && <>
            <circle r=".27" fill="transparent" />
            <circle className="vertex-selection" r={structure ? ".245" : ".14"} fill={structure ? "none" : "#ffe98c"} stroke={structure ? "#ffe98c" : "#62492b"} strokeWidth=".042" pointerEvents="none" />
            {!structure && <circle r=".045" fill="#69502e" pointerEvents="none" />}
          </>}
        </g>;
      })}
    </svg>
    {(modeToggle || showZoom) && <div className="board-toolbar">
      {modeToggle}
      {showZoom && <div className="map-zoom" role="group" aria-label="棋盘缩放">
        <button type="button" aria-label="缩小棋盘" title="缩小" disabled={zoom === 1} onClick={() => changeZoom(Math.max(1, zoom - 0.5))}>−</button>
        <button type="button" aria-label="放大棋盘" title="放大" disabled={zoom === 2.5} onClick={() => changeZoom(Math.min(2.5, zoom + 0.5))}>+</button>
      </div>}
    </div>}
  </div>;
}

function CandidateList({ map, choices, onPick }: BoardProps) {
  const board = geometry(map);
  const labelForVertex = (id: string) => (board.vertices.get(id)?.tiles ?? [])
    .map((tileId) => board.tiles.get(tileId))
    .filter((tile): tile is Tile => Boolean(tile))
    .map(labelForTile).join("、");
  const vertexIds = choices?.vertices ?? [];
  const edgeIds = choices?.edges ?? [];
  const tileIds = choices?.tiles ?? [];
  if (vertexIds.length + edgeIds.length + tileIds.length === 0) return null;
  return <details className="candidate-list">
    <summary>从列表选位置</summary>
    <div>
      {vertexIds.map((id) => <button key={id} type="button" onClick={() => onPick("vertex", id)}>
        {labelForVertex(id)} <small>路口 {id.slice(2)}</small>
      </button>)}
      {edgeIds.map((id) => <button key={id} type="button" onClick={() => onPick("edge", id)}>
        {(board.edges.get(id)?.tiles ?? []).map((tileId) => labelForTile(board.tiles.get(tileId)!)).join("、")}
        <small>道路 {id.slice(2).replace("/", " 至 ")}</small>
      </button>)}
      {tileIds.map((id) => <button key={id} type="button" onClick={() => onPick("tile", id)}>
        {labelForTile(board.tiles.get(id)!)} <small>地块 {id.slice(2)}</small>
      </button>)}
    </div>
  </details>;
}

export function MapPreview({ map }: { map: IslandMap }) {
  return <IslandBoardSvg map={map} buildings={NONE} roads={NONE} robberTileId={map.robberStartTileId} onPick={() => {}} showZoom={false} />;
}
