import { Component, lazy, Suspense, useCallback, useId, useMemo, useRef, useState } from "react";
import type { ComponentType, KeyboardEvent, PointerEvent, ReactNode } from "react";
import "./IslandBoard.css";
import { BoardResetButton } from "./BoardResetButton";
import { useBoardCamera } from "./IslandBoardCamera";
import type { PieceArrival } from "./useTableFeedback";
import { geometry, screenPoint, tileCenter, tileCorners } from "../shared/maps";
import type { Geometry, GridPoint } from "../shared/maps";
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
  toolbar?: ReactNode;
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
  wood: "#3e9e76", brick: "#dd6849", wool: "#a8cb57", grain: "#f2ba42", ore: "#7998b5", desert: "#e7ca90",
};
const NONE: Record<string, never> = {};

function average(a: GridPoint, b: GridPoint): GridPoint {
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
}
function asPolygon(points: GridPoint[]) {
  return points.map((point) => point.join(",")).join(" ");
}
function probabilityDots(number: number | null) {
  return number === null ? 0 : 6 - Math.abs(number - 7);
}
function labelForTile(tile: Tile) {
  return tile.number === null ? LAND_LABEL[tile.terrain] : `${LAND_LABEL[tile.terrain]} ${tile.number}`;
}
function nearbyTerrain(board: Geometry, id: string) {
  const site = board.vertices.get(id) ?? board.edges.get(id);
  return site?.tiles.map(tile => labelForTile(board.tiles.get(tile)!)).join("、") ?? "";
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
      fill={LAND_COLOR[map.tiles[i].terrain]} stroke="#fff4c9" strokeWidth=".082" strokeLinejoin="round" />)}
  </svg>;
}

export function IslandBoard(props: BoardProps & { highlightNumber?: number; allow3D?: boolean; onMobileList?: () => void }) {
  const mapKey = `${props.map.id}@${props.map.templateVersion}`;
  const [mode, setMode] = useState<"2D" | "3D">("2D");
  const [failure, setFailure] = useState(false);
  const fallback = useCallback(() => {
    setMode("2D");
    setFailure(true);
  }, []);
  const [listOpen, setListOpen] = useState(false);
  const listId = useId();
  const { choices } = props;
  const count = (choices?.vertices?.length ?? 0) + (choices?.edges?.length ?? 0) + (choices?.tiles?.length ?? 0);
  const hasThree = Boolean(ThreeBoard) && props.allow3D !== false;
  const modeToggle = hasThree && <div className="board-mode" role="group" aria-label="棋盘视图">
    <button type="button" aria-pressed={mode === "2D"} onClick={() => setMode("2D")}>2D</button>
    <button type="button" aria-pressed={mode === "3D"} onClick={() => { setFailure(false); setMode("3D"); }}>3D</button>
  </div>;
  const tools = <>{modeToggle}{count > 0 && <button className="board-list-toggle" type="button" aria-label={`从列表选位置，${count} 处可选`}
    aria-controls={listId} aria-expanded={listOpen} onClick={() => {
      if (props.onMobileList && matchMedia("(max-width: 760px)").matches) props.onMobileList();
      else setListOpen(!listOpen);
    }}>位置 <b>{count}</b></button>}</>;
  const pick = (kind: PickKind, id: string) => { setListOpen(false); props.onPick(kind, id); };
  return <div className="board-content">
    {mode === "3D" && ThreeBoard ? (
      <BoardBoundary onFailure={fallback}>
        <Suspense fallback={<IslandBoardSvg key={mapKey} {...props} onPick={pick} modeToggle={tools} />}>
          <div className="three-board"><ThreeBoard {...props} onPick={pick} onFailure={fallback} toolbar={tools} /></div>
        </Suspense>
      </BoardBoundary>
    ) : <IslandBoardSvg key={mapKey} {...props} onPick={pick} modeToggle={tools} />}
    {failure && <p className="board-note" role="status">3D 棋盘暂不可用，已回到 2D。</p>}
    {count > 0 && <div className={props.onMobileList ? "desktop-candidates" : undefined} id={listId} hidden={!listOpen}>{listOpen && <CandidateList {...props} onPick={pick} />}</div>}
  </div>;
}

function IslandBoardSvg({ map, buildings, roads, robberTileId, choices, onPick, piece, producing, highlightNumber, modeToggle, showZoom = true, previewSite }:
  BoardProps & { highlightNumber?: number; modeToggle?: ReactNode; showZoom?: boolean; previewSite?: string }) {
  const board = geometry(map);
  const water = useId();
  const coast = useMemo(() => [...board.edges.values()]
    .filter(({ tiles }) => tiles.length === 1)
    .map(({ vertices: [start, end] }) =>
      `M${screenPoint(board.vertices.get(start)!.point)}L${screenPoint(board.vertices.get(end)!.point)}`)
    .join(""), [board]);
  const { bounds, ports } = useMemo(() => {
    const points = [...board.vertices.values()].map(({ point }) => screenPoint(point));
    const xs = points.map(([x]) => x);
    const ys = points.map(([, y]) => y);
    // Frame the coast and the actual port signs, which often project farther on one side.
    const coastRadius = .36;
    let left = Math.min(...xs) - coastRadius, right = Math.max(...xs) + coastRadius;
    let top = Math.min(...ys) - coastRadius, bottom = Math.max(...ys) + coastRadius;
    const ports = map.ports.flatMap(port => {
      const edge = board.edges.get(port.edgeId);
      const tile = board.tiles.get(port.tileId);
      if (!edge || !tile) return [];
      const a = screenPoint(board.vertices.get(edge.vertices[0])!.point);
      const b = screenPoint(board.vertices.get(edge.vertices[1])!.point);
      const [mx, my] = average(a, b);
      const [cx, cy] = screenPoint(tileCenter(tile));
      const harbor: GridPoint = [mx + (mx - cx) * .72, my + (my - cy) * .72];
      left = Math.min(left, harbor[0] - .5);
      right = Math.max(right, harbor[0] + .5);
      top = Math.min(top, harbor[1] - .26);
      bottom = Math.max(bottom, harbor[1] + .26);
      return [{ port, a, b, harbor }];
    });
    const pad = showZoom ? .19 : .12;
    const bounds: [number, number, number, number] = [
      left - pad, top - pad, right - left + 2 * pad, bottom - top + 2 * pad,
    ];
    return { bounds, ports };
  }, [board, map.ports, showZoom]);
  const [left, top, width, height] = bounds;
  const camera = useBoardCamera(bounds, showZoom);
  const [near, setNear] = useState<string[]>([]);
  const [above, setAbove] = useState(false);
  const menuPressed = useRef(false);
  const tileOptions = new Set(choices?.tiles);
  const edgeOptions = new Set(choices?.edges);
  const vertexOptions = new Set(choices?.vertices);
  const pointFor = (id: string) => screenPoint(board.vertices.get(id)!.point);
  const preview = previewSite && board.vertices.get(previewSite);
  const pick = (kind: PickKind, id: string) => {
    if (!camera.gesture.current.moved) onPick(kind, id);
    setNear([]);
  };
  const nearSpots = near.filter(id => vertexOptions.has(id) || edgeOptions.has(id));
  function pickNearby(event: PointerEvent<SVGSVGElement>) {
    if (!camera.gesture.current.points.has(event.pointerId)) return;
    camera.handlers.onPointerUp(event);
    if (camera.gesture.current.moved || !vertexOptions.size && !edgeOptions.size) return;
    const matrix = event.currentTarget.getScreenCTM();
    if (!matrix) return;
    const pt = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
    const candidates = [...vertexOptions, ...edgeOptions].map(id => {
      const edge = board.edges.get(id);
      let [x, y] = pointFor(edge ? edge.vertices[0] : id);
      if (edge) {
        const [endX, endY] = pointFor(edge.vertices[1]);
        const dx = endX - x, dy = endY - y;
        const along = ((pt.x - x) * dx + (pt.y - y) * dy) / (dx * dx + dy * dy);
        const inset = Math.min(.85, Math.max(.15, along));
        x += dx * inset;
        y += dy * inset;
      }
      return { id, distance: Math.hypot(x - pt.x, y - pt.y) * matrix.a };
    }).filter(option => option.distance <= 22).sort((a, b) => a.distance - b.distance);
    const direct = candidates.length > 1 && candidates[0].distance <= 8 && candidates[1].distance - candidates[0].distance > 4;
    if (candidates.length === 1 || direct) {
      const id = candidates[0].id;
      pick(vertexOptions.has(id) ? "vertex" : "edge", id);
    } else {
      const rect = event.currentTarget.getBoundingClientRect();
      setAbove(event.clientY > rect.top + rect.height / 2);
      menuPressed.current = false;
      setNear(candidates.map(({ id }) => id));
    }
  }
  return <div className="svg-board" onKeyDown={event => { if (event.key === "Escape") setNear([]); }}>
    <svg ref={camera.svg} className="island-svg" viewBox={bounds.join(" ")}
      role="group" aria-label={`${map.name}棋盘`}
      {...camera.handlers} onPointerUp={pickNearby} onPointerDownCapture={() => setNear([])}>
      <defs>
        <radialGradient id={water + "-color"} r=".57">
          <stop stopColor="#169cb7" />
          <stop offset=".66" stopColor="#107ca5" />
          <stop offset="1" stopColor="#0a5984" />
        </radialGradient>
        <pattern id={water} width="3.8" height="2.6" patternUnits="userSpaceOnUse">
          <path d="M.2 .35q.16 .095 .32 0t.31 0m.91 1.56q.13 .08 .26 0t.26 0M3 1.13l.22 -.02"
            fill="none" stroke="#a9f5fa" strokeOpacity=".32" strokeWidth=".03" strokeLinecap="round" />
          <path d="M.67 .55h.21m1.44 .08h.39M.52 1.6l.16 .02M3 2.2h.49"
            stroke="#c8fbff" strokeOpacity=".19" strokeWidth=".04" strokeLinecap="round" />
        </pattern>
      </defs>
      <g className="board-ocean" pointerEvents="none">
        <rect x={left - 3} y={top - 3} width={width + 6} height={height + 6} fill={`url(#${water}-color)`} />
        <rect x={left - 3} y={top - 3} width={width + 6} height={height + 6} fill={`url(#${water})`} />
      </g>
      <g fill="none" strokeLinecap="round" pointerEvents="none" aria-hidden="true">
        <path d={coast} stroke="#459db0" strokeWidth=".66" />
        <path d={coast} stroke="#73c9c5" strokeWidth=".48" />
        <path d={coast} stroke="#33788a" strokeWidth=".32" transform="translate(0 .045)" />
        <path d={coast} stroke="#ffedbf" strokeWidth=".29" />
      </g>
      {map.tiles.map((tile) => {
        const [cx, cy] = screenPoint(tileCenter(tile));
        const polygon = asPolygon(tileCorners(tile).map(screenPoint));
        const isRobber = tile.id === robberTileId;
        const pickable = tileOptions.has(tile.id);
        const number = tile.number;
        const produced = producing?.includes(tile.id) || (number !== null && number === highlightNumber && !isRobber);
        const pips = probabilityDots(number);
        const ink = number === 6 || number === 8 ? "#c33220" : "#13374b";
        return <g key={tile.id} data-tile-id={tile.id} data-pickable={pickable || undefined}
          className={pickable ? "pickable tile-choice" : undefined}
          role={pickable ? "button" : undefined} tabIndex={pickable ? 0 : undefined}
          aria-label={pickable ? `移盗贼到${labelForTile(tile)}` : undefined}
          onClick={pickable ? () => pick("tile", tile.id) : undefined}
          onKeyDown={pickable ? (event) => onActivate(event, () => onPick("tile", tile.id)) : undefined}>
          <title>{labelForTile(tile)}{isRobber ? "，盗贼所在" : ""}</title>
          <polygon points={polygon} fill={LAND_COLOR[tile.terrain]} />
          <image href={`${SVG_ROOT}/board/${TILE_SVG[tile.terrain]}.svg`}
            x={cx - 60 / 55} y={cy - 60 / 55} width={120 / 55} height={120 / 55} pointerEvents="none" />
          <polygon points={polygon} pointerEvents="none" fill="none" stroke="#fff1cc" strokeWidth=".047" strokeLinejoin="round" />
          {produced && <polygon className="producing-tile" points={polygon} fill="#ffea7a44" stroke="#ffe47b" strokeWidth=".086" pointerEvents="none" />}
          {number !== null && <g className="tile-token" transform={`translate(${cx} ${cy + .285})`} pointerEvents="none" fill={ink}>
            <circle cy=".043" r=".38" fill="#183a40" opacity=".5" />
            <circle r=".374" fill={produced ? "#ffea6b" : "#fff9e8"} stroke="#55472c" strokeOpacity=".55" strokeWidth=".019" />
            <text y=".093" fontSize=".441" fontWeight="850" textAnchor="middle">{number}</text>
            {Array.from({ length: pips }, (_, i) => (
              <circle key={i} cx={(i - (pips - 1) / 2) * .081} cy=".201" r=".03" />
            ))}
          </g>}
          {preview && !preview.tiles.includes(tile.id) && <polygon points={polygon} fill="#073753" opacity=".47" />}
          {tileOptions.size > 0 && !pickable && <polygon points={polygon} fill="#123951" opacity=".4" pointerEvents="none" />}
          {isRobber && <g pointerEvents="none"
            transform={number === null ? `translate(${cx + .275} ${cy + .235})` : `translate(${cx + .538} ${cy - .16})`}>
            <circle cy=".03" r=".273" fill="#583d26" opacity=".55" />
            <circle r=".26" fill="#fff9e8" stroke="#183f50" strokeWidth=".032" />
            <image href={`${SVG_ROOT}/board/traveler.svg`} width="24" height="24"
              transform="translate(-.27 -.275) scale(.0225)" />
          </g>}
          {pickable && <polygon className="tile-choice-outline" points={polygon} fill="transparent" stroke="#ffe577" strokeWidth=".065" />}
        </g>;
      })}
      {ports.map(({ port, a, b, harbor }) => {
        const portName = port.resource ? RESOURCE_LABEL[port.resource] : "通用";
        const jetty = `M${a}L${harbor}L${b}`;
        return <g key={port.edgeId} pointerEvents="none">
          <title>{portName}港 {port.ratio}:1</title>
          <g fill="none" strokeLinejoin="round" strokeLinecap="round">
            <path d={jetty} stroke="#315565" strokeWidth=".086" />
            <path d={jetty} stroke="#efcd95" strokeWidth=".059" />
          </g>
          <g transform={`translate(${harbor[0]} ${harbor[1]})`}>
            <rect x="-.49" y="-.197" width=".98" height=".46" rx=".114" fill="#124669" />
            <rect x="-.49" y="-.241" width=".98" height=".46" rx=".114" fill="#fff7df" stroke="#153f55" strokeWidth=".022" />
            {port.resource
              ? <image href={`${SVG_ROOT}/resources/${port.resource}.svg`} width="24" height="24"
                transform="translate(-.456 -.208) scale(.01625)" />
              : <g transform="translate(-.272 -.017)" fill="none" stroke="#226584" strokeWidth=".032" strokeLinecap="round">
                <circle cy="-.1" r=".046" />
                <path d="M0-.055V.135M-.08-.02H.08M-.14.034Q0 .233 .14.034M-.14.034V.09M.14.034V.09" />
              </g>}
            <text x=".172" y=".092" fontSize=".294" fontWeight="800" textAnchor="middle" fill="#163c50">{port.ratio}:1</text>
          </g>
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
          aria-label={pickable ? `铺路，${nearbyTerrain(board, id)}，道路 ${id.slice(2)}` : undefined}
          onClick={pickable ? event => { if (!event.detail) onPick("edge", id); } : undefined}
          onKeyDown={pickable ? (event) => onActivate(event, () => onPick("edge", id)) : undefined}>
          {seat !== undefined && <g className={piece?.id === id ? "arriving-road" : undefined} pointerEvents="none">
            <title>{`${SEAT_STYLES[seat].name}席的道路`}</title>
            {piece?.id === id && <circle className="placed-site" cx={mid[0]} cy={mid[1]} r=".31" />}
            <path d={inset} pathLength="1" stroke="#fff1cb" strokeWidth=".196" strokeLinecap="round" />
            <path d={inset} pathLength="1" stroke={SEAT_STYLES[seat].color} strokeWidth=".128" strokeLinecap="round" />
            <text x={mid[0]} y={mid[1] + 0.056} textAnchor="middle" fontSize=".168" stroke="#fff5dd"
              strokeWidth=".042" paintOrder="stroke" fill={SEAT_STYLES[seat].color}>{SEAT_STYLES[seat].symbol}</text>
          </g>}
          {pickable && <>
            {/* A vertical path alone has a zero-width focus box, regardless of its stroke. */}
            <circle cx={mid[0]} cy={mid[1]} r=".225" fill="transparent" />
            <path d={line} stroke="transparent" strokeWidth=".45" fill="none" />
            <path d={inset} stroke="#143a53" strokeWidth=".218" strokeLinecap="round" pointerEvents="none" />
            <path className="edge-selection" d={inset} stroke="#fff28b" strokeWidth=".132" strokeLinecap="round" pointerEvents="none" />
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
          tabIndex={pickable ? 0 : undefined} aria-label={pickable ? `${structure ? "升级城市" : "建村"}，${nearbyTerrain(board, id)}，路口 ${id.slice(2)}` : undefined}
          onClick={pickable ? event => { if (!event.detail) onPick("vertex", id); } : undefined}
          onKeyDown={pickable ? (event) => onActivate(event, () => onPick("vertex", id)) : undefined}>
          {structure && <g className={piece?.id === id ? "arriving-building" : undefined}>
            <title>{`${SEAT_STYLES[structure.seat].name}席的${structure.kind === "city" ? "城市" : "村庄"}`}</title>
            {piece?.id === id && <circle className="placed-site" r=".32" />}
            <path d={silhouette} transform="translate(0 .042)" fill="#332716" opacity=".64"
              stroke="#332716" strokeWidth=".075" strokeLinejoin="round" />
            <path d={silhouette} fill={color} stroke="#fff3ce" strokeWidth=".05" strokeLinejoin="round" />
            <path d={structure.kind === "city" ? "M-.21-.06l.09-.08.1.08v.014h-.19ZM.04-.18l.07-.066.09.085v.014H.04Z"
              : "M-.14-.048 0-.19.14-.048Z"} fill="#ffe8b7" opacity=".44" />
            <text x="0" y=".092" textAnchor="middle" fill="#fff5dd" fontSize=".153" pointerEvents="none">{symbol}</text>
          </g>}
          {pickable && <>
            <circle r=".32" fill="transparent" />
            {structure && <circle r=".312" fill="none" stroke="#113c55" strokeWidth=".097" pointerEvents="none" />}
            <circle className="vertex-selection" r={structure ? ".312" : ".112"} fill={structure ? "none" : "#fff296"}
              stroke={structure ? "#fff296" : "#113c55"} strokeWidth={structure ? ".058" : ".038"} pointerEvents="none" />
          </>}
        </g>;
      })}
      {preview && <g transform={`translate(${screenPoint(preview.point)})`}>
        <circle r=".36" fill="#bb3826" stroke="white" strokeWidth=".08" />
        <path d="M-.2-.02L0-.2.2-.02H.15V.17H.04V.04H-.04V.17H-.15V-.02Z" fill="white" />
      </g>}
      {nearSpots.map((id, index) => {
        const edge = board.edges.get(id);
        const [cx, cy] = edge ? average(pointFor(edge.vertices[0]), pointFor(edge.vertices[1])) : pointFor(id);
        return <g key={id} pointerEvents="none" aria-hidden="true" className="nearby-pin">
          <circle cx={cx} cy={cy} r=".27" /><text x={cx} y={cy} dy=".35em" textAnchor="middle">{index + 1}</text>
        </g>;
      })}
    </svg>
    {nearSpots.length > 0 && <div className="nearby-choices" data-above={above} role="group" aria-label="选择落点"
      onPointerDownCapture={() => { menuPressed.current = true; }}
      onClickCapture={event => {
        if (event.detail > 0 && !menuPressed.current) { event.preventDefault(); event.stopPropagation(); }
        menuPressed.current = false;
      }}>
      {nearSpots.map((id, index) => {
        const edge = board.edges.get(id);
        return <button key={id} data-choice-id={id} type="button" onClick={() => pick(edge ? "edge" : "vertex", id)}>
          <b>{index + 1}</b> {nearbyTerrain(board, id)}
        </button>;
      })}
      <button type="button" onClick={() => setNear([])}>取消</button>
    </div>}
    {(modeToggle || showZoom) && <div className="board-toolbar">
      {modeToggle}
      {showZoom && <div className="map-zoom" role="group" aria-label="棋盘缩放">
        <button type="button" aria-label="缩小棋盘" title="缩小" disabled={camera.zoom <= 1} onClick={() => camera.changeZoom(camera.zoom - 0.5)}>−</button>
        <BoardResetButton disabled={camera.zoom <= 1} onReset={() => camera.changeZoom(1)} />
        <button type="button" aria-label="放大棋盘" title="放大" disabled={camera.zoom >= 3} onClick={() => camera.changeZoom(camera.zoom + 0.5)}>+</button>
      </div>}
    </div>}
  </div>;
}

// Keep the fast, direct board taps. In the phone list, preview the actual site
// with the current settlements and roads before committing an opening move.
export function PositionPicker(props: BoardProps & { opening: boolean }) {
  const { map, choices, onPick, opening } = props;
  const [all, setAll] = useState(false);
  const [selected, setSelected] = useState("");
  const count = choices?.vertices?.length ?? 0;
  if (opening && selected && choices?.vertices?.includes(selected)) {
    return <div className="site-preview">
      <IslandBoardSvg {...props} choices={undefined} showZoom={false} previewSite={selected} />
      <strong role="status">{nearbyTerrain(geometry(map), selected)}</strong>
      <div>
        <button className="secondary" type="button" autoFocus onClick={() => setSelected("")}>重新选择</button>
        <button className="primary" type="button" onClick={() => onPick("vertex", selected)}>在此建村</button>
      </div>
    </div>;
  }
  return <>
    {opening && <p className="site-caption">{all || count <= 3 ? "按相邻地块的圆点总数排序" : "优先展示相邻地块圆点最多的 3 个路口"}，点选可预览。</p>}
    <CandidateList map={map} choices={choices} limit={opening && !all ? 3 : undefined}
      onPick={opening ? (_, id) => setSelected(id) : onPick} />
    {opening && count > 3 && !all && <button className="text-button more-sites" type="button"
      onClick={() => setAll(true)}>查看全部 {count} 个路口</button>}
  </>;
}

function CandidateList({ map, choices, onPick, limit }: Pick<BoardProps, "map" | "choices" | "onPick"> & { limit?: number }) {
  const board = geometry(map);
  const islandId = useId();
  const vertex = (id: string) => board.vertices.get(id)!;
  const edgeCenter = (id: string) => {
    const [a, b] = board.edges.get(id)!.vertices;
    return average(vertex(a).point, vertex(b).point);
  };
  const dots = (id: string) => vertex(id).tiles.reduce((n, tile) => n + probabilityDots(board.tiles.get(tile)!.number), 0);
  const vertexIds = [...(choices?.vertices ?? [])].sort((a, b) => dots(b) - dots(a)).slice(0, limit);
  const edgeIds = choices?.edges ?? [];
  const tileIds = choices?.tiles ?? [];
  if (vertexIds.length + edgeIds.length + tileIds.length === 0) return null;
  // Use one shared SVG outline for the entire list, even with 8 seats.
  const points = [...board.vertices.values()].map(({ point }) => screenPoint(point));
  const xs = points.map(([x]) => x), ys = points.map(([, y]) => y);
  const left = Math.min(...xs) - 1, top = Math.min(...ys) - 1;
  const viewBox = [left, top, Math.max(...xs) - left + 1, Math.max(...ys) - top + 1].join(" ");
  const pin = (point: GridPoint, tiles: string[]) => {
    const [x, y] = screenPoint(point);
    return <svg className="candidate-pin" aria-hidden="true" viewBox={viewBox}>
      <use href={`#${islandId}`} />
      {tiles.map(id => {
        const tile = board.tiles.get(id)!;
        return <polygon key={id} points={asPolygon(tileCorners(tile).map(screenPoint))}
          fill={LAND_COLOR[tile.terrain]} stroke="#16384b" strokeWidth=".1" />;
      })}
      <circle cx={x} cy={y} r=".69" fill="#b52e1d" stroke="#fff" strokeWidth=".3" />
    </svg>;
  };
  return <div className="candidate-list" role="group" aria-label="可选位置">
    <svg width="0" height="0" aria-hidden="true"><defs>
      <g id={islandId} fill="#9ec4cd" stroke="#fff9e9" strokeWidth=".09">
        {map.tiles.map(tile => <polygon key={tile.id} points={asPolygon(tileCorners(tile).map(screenPoint))} />)}
      </g>
    </defs></svg>
    <div>
      {vertexIds.map((id) => <button key={id} data-choice-id={id} type="button" onClick={() => onPick("vertex", id)}>
        {pin(vertex(id).point, vertex(id).tiles)}
        <span>{nearbyTerrain(board, id)} <small>{dots(id)} 个圆点 · 路口 {id.slice(2)}</small></span>
      </button>)}
      {edgeIds.map((id) => <button key={id} data-choice-id={id} type="button" onClick={() => onPick("edge", id)}>
        {pin(edgeCenter(id), board.edges.get(id)!.tiles)}
        <span>{nearbyTerrain(board, id)} <small>道路 {id.slice(2).replace("/", " 至 ")}</small></span>
      </button>)}
      {tileIds.map((id) => <button key={id} data-choice-id={id} type="button" onClick={() => onPick("tile", id)}>
        {pin(tileCenter(board.tiles.get(id)!), [id])}
        <span>{labelForTile(board.tiles.get(id)!)} <small>地块 {id.slice(2)}</small></span>
      </button>)}
    </div>
  </div>;
}

export function MapPreview({ map, zoomable = false }: { map: IslandMap; zoomable?: boolean }) {
  return <IslandBoardSvg map={map} buildings={NONE} roads={NONE} robberTileId={map.robberStartTileId} onPick={() => {}} showZoom={zoomable} />;
}
