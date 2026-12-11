import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { IslandBoard } from "../../src/components/IslandBoard";
import type { BoardChoices, PickKind } from "../../src/components/IslandBoard";
import { geometry, PLAYABLE_MAPS } from "../../src/shared/maps";
import type { Building, SeatId } from "../../src/shared/model";
import "../../src/styles.css";

const mapId = new URLSearchParams(location.search).get("map");
const map = PLAYABLE_MAPS.find(candidate => candidate.id === mapId) ?? PLAYABLE_MAPS[0];
const board = geometry(map);
const buildings: Record<string, Building> = {
  "v:-1,-1": { seat: 0, kind: "settlement" }, "v:2,2": { seat: 1, kind: "city" },
  "v:0,-4": { seat: 2, kind: "city" }, "v:1,5": { seat: 3, kind: "settlement" },
};
const roads: Record<string, SeatId> = {
  "e:-2,-2/-1,-1": 0, "e:1,1/2,2": 1, "e:-1,-5/0,-4": 2, "e:0,4/1,5": 3,
};
const options: Record<PickKind, BoardChoices> = {
  vertex: { vertices: [...board.vertices.keys()].filter((id) => !buildings[id]) },
  edge: { edges: [...board.edges.keys()].filter((id) => roads[id] === undefined) },
  tile: { tiles: map.tiles.filter((tile) => tile.id !== map.robberStartTileId).map((tile) => tile.id) },
};
const harness = window as typeof window & {
  picks: [PickKind, string][];
  showChoices: (kind: PickKind | "none") => void;
  moveTraveler: (tileId: string) => void;
};
harness.picks = [];

function Fixture() {
  const [kind, setKind] = useState<PickKind | "none">("vertex");
  const [robberTileId, setRobberTileId] = useState(map.robberStartTileId);
  harness.showChoices = setKind;
  harness.moveTraveler = setRobberTileId;
  return <main className="room-shell table-shell"><section className="map-panel">
    <IslandBoard map={map} buildings={buildings} roads={roads} robberTileId={robberTileId} choices={kind === "none" ? undefined : options[kind]}
      onPick={(targetKind, id) => harness.picks.push([targetKind, id])} />
  </section></main>;
}

createRoot(document.getElementById("root")!).render(<StrictMode><Fixture /></StrictMode>);
