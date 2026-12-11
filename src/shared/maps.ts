import templates from "../../island-maps.json" with { type: "json" };
import { islandRulesIdForSeats } from "./model";
import type { IslandMap, IslandRulesId, Tile, Port, SeatCount } from "./model";

export const PLAYABLE_MAPS: IslandMap[] = templates.maps.map((map) => ({
  id: map.id,
  rulesId: map.rulesId as IslandRulesId,
  templateVersion: map.templateVersion,
  name: map.name,
  focus: map.focus,
  description: map.description,
  landmark: map.landmark,
  robberStartTileId: map.robberStartTileId,
  tiles: map.tiles as Tile[],
  ports: map.ports as Port[],
}));

export function mapsForSeats(seatCount: SeatCount): IslandMap[] {
  return PLAYABLE_MAPS.filter(({ rulesId }) => rulesId === islandRulesIdForSeats(seatCount));
}

const CORNERS = templates.coordinates.cornersClockwiseFromTop;
export type GridPoint = [number, number];
export const PIXEL_X = Math.sqrt(3) / 2;
export function screenPoint([x, y]: GridPoint): GridPoint {
  return [x * PIXEL_X, y / 2];
}
export function tileCenter(tile: Pick<Tile, "q" | "r">): GridPoint {
  return [2 * tile.q + tile.r, 3 * tile.r];
}
export function tileCorners(tile: Tile): GridPoint[] {
  const [x, y] = tileCenter(tile);
  return CORNERS.map(([dx, dy]) => [x + dx, y + dy]);
}
function vertexId([x, y]: GridPoint) {
  return `v:${x},${y}`;
}
function comparePoints(a: GridPoint, b: GridPoint) {
  return a[0] - b[0] || a[1] - b[1];
}

export interface Vertex {
  id: string;
  point: GridPoint;
  tiles: string[];
  neighbors: string[];
  edges: string[];
}
export interface Edge {
  id: string;
  vertices: [string, string];
  tiles: string[];
}
export interface Geometry {
  vertices: Map<string, Vertex>;
  edges: Map<string, Edge>;
  tileVertices: Map<string, string[]>;
  tiles: Map<string, Tile>;
  producing: Map<number, Tile[]>;
}

const geometryByMap = new Map<string, Geometry>();
export function geometry(map: IslandMap): Geometry {
  const key = `${map.id}@${map.templateVersion}`;
  const existing = geometryByMap.get(key);
  if (existing) return existing;
  const vertices = new Map<string, Vertex>();
  const edges = new Map<string, Edge>();
  const tileVertices = new Map<string, string[]>();
  const tiles = new Map<string, Tile>();
  const producing = new Map<number, Tile[]>();
  for (const tile of map.tiles) {
    tiles.set(tile.id, tile);
    if (tile.number !== null) {
      const producingTiles = producing.get(tile.number) ?? [];
      producingTiles.push(tile);
      producing.set(tile.number, producingTiles);
    }
    const corners = tileCorners(tile);
    tileVertices.set(tile.id, corners.map(vertexId));
    for (const point of corners) {
      const id = vertexId(point);
      if (!vertices.has(id)) vertices.set(id, { id, point, tiles: [], neighbors: [], edges: [] });
      vertices.get(id)!.tiles.push(tile.id);
    }
    for (const [index, first] of corners.entries()) {
      const second = corners[(index + 1) % 6];
      const [a, b] = comparePoints(first, second) < 0 ? [first, second] : [second, first];
      const id = `e:${a.join(",")}/${b.join(",")}`;
      if (!edges.has(id)) {
        const va = vertexId(a);
        const vb = vertexId(b);
        vertices.get(va)!.edges.push(id);
        vertices.get(vb)!.edges.push(id);
        vertices.get(va)!.neighbors.push(vb);
        vertices.get(vb)!.neighbors.push(va);
        edges.set(id, { id, vertices: [va, vb], tiles: [] });
      }
      edges.get(id)!.tiles.push(tile.id);
    }
  }
  const result = { vertices, edges, tileVertices, tiles, producing };
  geometryByMap.set(key, result);
  return result;
}
