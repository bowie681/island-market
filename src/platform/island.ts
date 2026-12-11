import { createPractice } from "../game/practice";
import { projectView } from "../game/projection";
import { applyCommand, createSnapshot, joinSnapshot, migrateIslandSnapshot } from "../game/rules";
import type { Snapshot } from "../game/rules";
import { mapsForSeats } from "../shared/maps";
import type { IslandMap, SeatCount } from "../shared/model";
import type { GamePlugin } from "./contracts";

type IslandConfig = { map: IslandMap; seatCount: SeatCount; practice?: boolean };

export const islandPlugin: GamePlugin<Snapshot, IslandConfig> = {
  config(setup) {
    if (setup.gameKind !== "island" || (setup.practice && setup.seatCount !== 4)) return null;
    const map = mapsForSeats(setup.seatCount).find(({ id }) => id === setup.mapId);
    return map ? { map, seatCount: setup.seatCount, practice: setup.practice } : null;
  },
  initialize: ({ map, seatCount, practice }, name, input) => practice
    ? createPractice(map, name, input) : createSnapshot(map, name, input, seatCount),
  join: joinSnapshot,
  apply(state, seatId, { action, ...command }, input) {
    if (action.type === "submit-number") return { ok: false, error: "not-allowed" };
    return applyCommand(state, seatId, { ...command, action }, input);
  },
  project: projectView,
  migrate: migrateIslandSnapshot,
};
