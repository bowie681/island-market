import assert from "node:assert/strict";
import { test } from "node:test";
import { nextComputerSeat, createPractice, playComputer, practiceAction } from "../src/game/practice";
import { projectView } from "../src/game/projection";
import { applyCommand, createSnapshot, joinSnapshot } from "../src/game/rules";
import type { Snapshot } from "../src/game/rules";
import { supportsRoomSetup } from "../src/platform/games";
import { mapsForSeats } from "../src/shared/maps";
import { countCards } from "../src/shared/model";
import type { Action } from "../src/shared/protocol";

function seeded(seed: number) {
  let serial = 0;
  return { now: 1000, random: { id: () => "test-" + ++serial, int(limit: number) {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return Math.floor(seed * limit / 0x100000000);
  } } };
}

for (const [index, map] of mapsForSeats(4).entries()) {
  test("practice reaches victory on " + map.name, () => {
    const input = seeded(410 + index);
    let state = createPractice(map, "测试", input);
    assert.equal(state.phase, "setup-settlement");
    assert.equal(state.seats.length, 4);
    assert.equal(joinSnapshot(state, "第五人"), null);
    for (let step = 0; !state.winner && step < 4000; step++) {
      const before = state;
      const move = playComputer(state, input);
      if (move) state = move.state;
      else {
        const view = projectView(state, 0, input.now);
        assert(view.viewer === "player" && (view.actor === 0 || view.you.actions.discard));
        const action = practiceAction(view);
        let result = applyCommand(state, 0, { type: "command", gameId: state.gameId, phaseId: state.phaseId,
          id: input.random.id(), action }, input);
        if (!result.ok && result.error === "bank-unavailable") {
          result = applyCommand(state, 0, { type: "command", gameId: state.gameId, phaseId: state.phaseId,
            id: input.random.id(), action: { type: "end-turn" } }, input);
        }
        assert(result.ok);
        state = result.state;
      }
      if (state.roll?.production && state.roll.id !== before.roll?.id) {
        assert.deepEqual(state.roll.production.gains, state.seats.map((seat, i) =>
          countCards(seat.hand) - countCards(before.seats[i].hand)));
        assert(!state.roll.production.tiles.includes(state.robberTileId));
      }
      input.now += 1000;
    }
    assert(state.winner && state.winner.score >= 10);
    assert.equal(nextComputerSeat(state), null);
  });
}

test("only practice seats act, outstanding discards and offers wake a computer on the human turn", () => {
  const input = seeded(9), map = mapsForSeats(4)[0];
  assert.equal(nextComputerSeat(createSnapshot(map, "普通房间", input)), null);
  assert.equal(supportsRoomSetup({ gameKind: "island", mapId: mapsForSeats(5)[0].id, seatCount: 5, practice: true }), false);
  let state: Snapshot = createPractice(map, "房主", input);
  state.phase = "action";
  state.actor = 0;
  state.primarySeatId = 0;
  state.seats[0].hand.wood = 4;
  state.seats[2].hand.brick = 2;
  function host(action: Action) {
    const result = applyCommand(state, 0, { type: "command", gameId: state.gameId, phaseId: state.phaseId,
      id: input.random.id(), action }, input);
    assert(result.ok);
    state = result.state;
  }
  for (const amount of [1, 2]) {
    host({ type: "offer-trade", targetSeatId: 2, give: { wood: 1 }, want: { brick: amount } });
    host({ type: "pause" });
    assert.equal(playComputer(state, input), null);
    host({ type: "resume" });
    const reply = playComputer(state, input)!;
    assert.equal(reply.action.type, "respond-trade");
    assert.equal(reply.action.response, amount === 1 ? "accept" : "decline");
    state = reply.state;
    assert.equal(state.offers.length, 0);
  }
  host({ type: "offer-trade", give: { wood: 1 }, want: { brick: 1 } });
  const originalHands = state.seats.map(seat => seat.hand);
  for (const bot of [1, 2, 3]) {
    const reply = playComputer(state, input)!;
    assert.equal(reply.seat, bot);
    state = reply.state;
  }
  assert.deepEqual(state.marketOffer?.responses, { 1: "decline", 2: "accept", 3: "decline" });
  assert.equal(nextComputerSeat(state), null);
  assert.deepEqual(state.seats.map(seat => seat.hand), originalHands);
  host({ type: "confirm-trade", offerId: state.marketOffer!.id, revision: 1, partnerSeatId: 2 });
  assert.equal(state.marketOffer, undefined);
  assert.equal(state.seats[2].hand.wood, originalHands[2].wood + 1);
  state.phase = "discard";
  state.discards = { 0: { id: "host", count: 1 }, 2: { id: "bot", count: 1 } };
  const discard = playComputer(state, input)!;
  assert.equal(discard.seat, 2);
  assert.equal(discard.action.type, "discard");
  assert.deepEqual(Object.keys(discard.state.discards), ["0"]);
  assert.equal(nextComputerSeat(discard.state), null);
});
