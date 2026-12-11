import type { SeatCount, SeatId } from "../shared/model";
import type { ErrorCode, GameKind, PlatformCommand, PlatformView } from "../shared/protocol";

export type RoomSetup = { seatCount: SeatCount } & (
  | { gameKind: "island"; mapId: string; practice?: boolean }
  | { gameKind: "number-cove" }
);

export interface RuleInput {
  now: number;
  random: { int(maxExclusive: number): number; id(): string };
}

export interface GameSnapshot {
  practice?: true;
  gameKind: GameKind;
  gameId: string;
  version: number;
  rulesId: string;
  rulesVersion: number;
  schemaVersion: number;
  phase: string;
}

type Join<S> = { state: S; seatId: SeatId } | null;
export type Resolution<S> = { ok: true; state: S } | { ok: false; error: ErrorCode };

export interface GamePlugin<S extends GameSnapshot, Config> {
  config(setup: RoomSetup): Config | null;
  initialize(config: Config, name: string, input: RuleInput): S;
  join(state: S, name: string): Join<S>;
  apply(state: S, seatId: SeatId, command: PlatformCommand, input: RuleInput): Resolution<S>;
  project(state: S, seatId: SeatId | null, now: number): PlatformView;
  migrate(raw: unknown): S;
}

export interface ActiveGame {
  snapshot: GameSnapshot;
  join(name: string): Join<ActiveGame>;
  apply(seatId: SeatId, command: PlatformCommand, input: RuleInput): Resolution<ActiveGame>;
  project(seatId: SeatId | null, now: number): PlatformView;
}

export function registerGame<S extends GameSnapshot, Config>(plugin: GamePlugin<S, Config>) {
  function active(snapshot: S): ActiveGame {
    return {
      snapshot,
      join(name) {
        const joined = plugin.join(snapshot, name);
        return joined && { state: active(joined.state), seatId: joined.seatId };
      },
      apply(seatId, command, input) {
        const result = plugin.apply(snapshot, seatId, command, input);
        return result.ok ? { ok: true, state: active(result.state) } : result;
      },
      project: (seatId, now) => plugin.project(snapshot, seatId, now),
    };
  }

  return {
    supports: (setup: RoomSetup) => plugin.config(setup) !== null,
    create(setup: RoomSetup, name: string, input: RuleInput) {
      const config = plugin.config(setup);
      return config === null ? null : active(plugin.initialize(config, name, input));
    },
    restore: (raw: unknown) => active(plugin.migrate(raw)),
  };
}
