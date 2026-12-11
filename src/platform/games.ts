import { numberCovePlugin } from "../game/number-cove";
import type { GameKind } from "../shared/protocol";
import { registerGame } from "./contracts";
import type { RoomSetup, RuleInput } from "./contracts";
import { islandPlugin } from "./island";

const games = {
  island: registerGame(islandPlugin),
  "number-cove": registerGame(numberCovePlugin),
} satisfies Record<GameKind, ReturnType<typeof registerGame>>;

const UNSUPPORTED_SNAPSHOT = "Unsupported room snapshot";

export function isUnsupportedSnapshot(error: unknown): boolean {
  return error instanceof Error && error.message === UNSUPPORTED_SNAPSHOT;
}

function savedGameKind(raw: unknown): GameKind | null {
  if (!raw || typeof raw !== "object") return null;
  if ("gameKind" in raw) {
    if (raw.gameKind === "island" || raw.gameKind === "number-cove") return raw.gameKind;
    return null;
  }
  if ("schemaVersion" in raw && raw.schemaVersion === 1 &&
      "rulesId" in raw && raw.rulesId === "base_4" && "rulesVersion" in raw && raw.rulesVersion === 1) {
    return "island";
  }
  return null;
}

export function supportsRoomSetup(setup: RoomSetup): boolean {
  return games[setup.gameKind].supports(setup);
}

export function createGame(setup: RoomSetup, name: string, input: RuleInput) {
  return games[setup.gameKind].create(setup, name, input);
}

export function restoreGame(raw: unknown) {
  const kind = savedGameKind(raw);
  if (!kind) throw new Error(UNSUPPORTED_SNAPSHOT);
  try {
    return games[kind].restore(raw);
  } catch {
    throw new Error(UNSUPPORTED_SNAPSHOT);
  }
}
