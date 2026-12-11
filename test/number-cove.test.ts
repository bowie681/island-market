import assert from "node:assert/strict";
import { test } from "node:test";
import { numberCovePlugin } from "../src/game/number-cove";
import { restoreGame, supportsRoomSetup } from "../src/platform/games";
import { mapsForSeats } from "../src/shared/maps";
import type { SeatCount, SeatId } from "../src/shared/model";
import { actionSchema, clientMessageSchema } from "../src/shared/protocol";
import type { PlatformAction } from "../src/shared/protocol";

const input = { now: 1000, random: { int: () => 0, id: () => "test-cove" } };

function cove(seats: SeatCount) {
  let state = numberCovePlugin.initialize(seats, "房主", input);
  function command(seatId: SeatId, action: PlatformAction, now = input.now, phaseId = state.phaseId) {
    const result = numberCovePlugin.apply(state, seatId, {
      type: "command", id: "command", gameId: state.gameId, phaseId, action,
    }, { ...input, now });
    if (result.ok) state = result.state;
    return result;
  }
  return {
    get state() { return state; },
    join(name: string) {
      const joined = numberCovePlugin.join(state, name);
      if (joined) state = joined.state;
      return joined?.seatId;
    },
    command,
    project: (seatId: SeatId | null) => numberCovePlugin.project(state, seatId, input.now),
  };
}

test("guessing rounds seal each seat and preserve the soft deadline during a host pause", () => {
  const game = cove(5);
  assert.deepEqual(game.command(0, { type: "start" }), { ok: false, error: "not-ready" });
  for (let seat = 1; seat < 5; seat++) assert.equal(game.join(`玩家 ${seat}`), seat);
  assert.equal(game.join("超出席位"), undefined);
  assert.equal(game.command(1, { type: "start" }).ok, false);
  assert.equal(game.command(0, { type: "start" }).ok, true);
  assert.equal(game.state.deadlineAt, 61_000);
  assert.equal(game.command(1, { type: "pause" }).ok, false);
  assert.equal(game.command(0, { type: "pause" }, 3000).ok, true);
  assert.equal(game.state.pausedRemainingMs, 58_000);
  assert.equal(game.command(4, { type: "submit-number", value: 6 }).ok, false);
  assert.equal(game.command(0, { type: "resume" }, 7000).ok, true);
  assert.equal(game.state.deadlineAt, 65_000);
  assert.equal(game.command(4, { type: "submit-number", value: 10 }, 66_000).ok, true);
  assert.deepEqual(game.command(4, { type: "submit-number", value: 0 }), { ok: false, error: "already-submitted" });

  const alternate = { ...game.state, submissions: [{ seatId: 4 as const, value: 0 }] };
  for (const outsider of [0, 1, null] as const) {
    assert.deepEqual(game.project(outsider), numberCovePlugin.project(alternate, outsider, input.now));
  }
  const own = game.project(4);
  assert(own.viewer === "player");
  assert.equal(own.you.submittedNumber, 10);
});

test("number cove settles three rounds and scores exact ties", () => {
  const game = cove(4);
  for (const name of ["甲", "乙", "丙"]) game.join(name);
  assert.equal(game.command(0, { type: "start" }).ok, true);
  const picks = [[0, 4, 6, 10], [4, 7, 5, 2], [0, 5, 5, 10]];
  const roundWinners = [[1, 2], [0, 2], [1, 2]];
  for (const [round, values] of picks.entries()) {
    const phaseId = game.state.phaseId;
    for (const [seat, value] of values.entries()) {
      assert.equal(game.command(seat as SeatId, { type: "submit-number", value }).ok, true);
      if (seat < values.length - 1) assert.equal(game.project(null).rounds.length, round);
    }
    assert.deepEqual(game.project(null).rounds[round].closestSeatIds, roundWinners[round]);
    assert.deepEqual(game.command(0, { type: "submit-number", value: 0 }, input.now, phaseId), {
      ok: false, error: "stale-phase",
    });
  }
  const final = game.project(null);
  assert.equal(final.phase, "finished");
  assert.equal(final.deadlineAt, null);
  assert.equal(final.rounds[1].average, 4.5);
  assert.deepEqual(final.seats.map(({ score }) => score), [1, 2, 3, 0]);
  assert.deepEqual(final.winnerSeatIds, [2]);
  assert.equal(game.command(0, { type: "submit-number", value: 0 }).ok, false);
});

test("platform dispatch rejects unsupported frozen snapshots and keeps island command parsing compatible", () => {
  const restored = cove(8).state;
  assert.equal(restoreGame(restored).snapshot.rulesVersion, 1);
  for (const unsupported of [{ schemaVersion: 2 }, { rulesVersion: 2 }, { rulesId: "other-cove" }, { gameKind: "other" }]) {
    assert.throws(() => restoreGame({ ...restored, ...unsupported }), /Unsupported room snapshot/);
  }
  const mapId = mapsForSeats(8)[0].id;
  assert.equal(supportsRoomSetup({ gameKind: "island", mapId, seatCount: 8 }), true);
  assert.equal(supportsRoomSetup({ gameKind: "island", mapId, seatCount: 4 }), false);
  const command = { type: "command", id: "test", gameId: "test-game", phaseId: 1 };
  assert.equal(actionSchema.safeParse({ type: "steal", targetSeatId: 7 }).success, true);
  assert.equal(actionSchema.safeParse({ type: "steal", targetSeatId: 8 }).success, false);
  assert.equal(actionSchema.safeParse({ type: "discard", requestId: "pending", cards: { wood: 40 } }).success, true);
  assert.equal(actionSchema.safeParse({ type: "discard", requestId: "pending", cards: { wood: 41 } }).success, false);
  assert.equal(actionSchema.safeParse({ type: "submit-number", value: 0 }).success, false);
  for (const value of [0, 10]) {
    assert.equal(clientMessageSchema.safeParse({ ...command, action: { type: "submit-number", value } }).success, true);
  }
  for (const value of [-1, 1.5, 11, "5"]) {
    assert.equal(clientMessageSchema.safeParse({ ...command, action: { type: "submit-number", value } }).success, false);
  }
});
