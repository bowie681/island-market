import assert from "node:assert/strict";
import { test } from "node:test";
import { projectView } from "../src/game/projection";
import { applyCommand, availableActions, createSnapshot, joinSnapshot, migrateIslandSnapshot } from "../src/game/rules";
import type { RuleInput, Snapshot } from "../src/game/rules";
import { geometry, mapsForSeats, PLAYABLE_MAPS } from "../src/shared/maps";
import { emptyCounts, islandResourceLimit, RESOURCES, SEAT_STYLES } from "../src/shared/model";
import type { Bundle, IslandMap, SeatCount, SeatId } from "../src/shared/model";
import type { Action, ErrorCode } from "../src/shared/protocol";
import templates from "../island-maps.json" with { type: "json" };

const SIZES = [4, 5, 6, 7, 8] as const;
const OFFSET = { 4: null, 5: 3, 6: 3, 7: 3, 8: 4 } as const;
const QUOTAS = {
  base_4: { tiles: 19, deserts: 1, ports: 9, bank: 19, cards: [14, 5, 2, 2, 2] },
  paired_2025: { tiles: 30, deserts: 2, ports: 11, bank: 24, cards: [20, 5, 3, 3, 3] },
  house_37_v1: { tiles: 37, deserts: 1, ports: 12, bank: 40, cards: [28, 10, 4, 4, 4] },
} as const;
const CARD_KINDS = ["knight", "victory-point", "road-building", "year-of-plenty", "monopoly"] as const;

let serial = 0;
function input(now = 1_000, values: number[] = []): RuleInput {
  return { now, random: { id: () => `multiplayer-${++serial}`, int: () => values.shift() ?? 0 } };
}

function submit(state: Snapshot, seat: SeatId, action: Action, context = input(), phaseId = state.phaseId) {
  return applyCommand(state, seat, { type: "command", id: `cmd-${++serial}`, gameId: state.gameId, phaseId, action }, context);
}

function send(state: Snapshot, seat: SeatId, action: Action, context = input()): Snapshot {
  const result = submit(state, seat, action, context);
  if (!result.ok) assert.fail(`${action.type}: ${result.error}`);
  return result.state;
}

function refuse(state: Snapshot, seat: SeatId, action: Action, error: ErrorCode, phaseId = state.phaseId) {
  assert.deepEqual(submit(state, seat, action, input(), phaseId), { ok: false, error });
}

function example(map: IslandMap) {
  return templates.maps.find(({ id }) => id === map.id)!.checks.openingExample.slice();
}

function openTable(seatCount: SeatCount, map = mapsForSeats(seatCount)[0], placements = example(map)): Snapshot {
  const created = createSnapshot(map, "房主", input(), seatCount);
  assert.equal(created.seatCount, seatCount);
  assert.equal(created.rulesId, map.rulesId);
  assert.equal(availableActions(created, 0).canStart, false);
  refuse(created, 0, { type: "start" }, "not-ready");
  let state = created;
  for (let index = 1; index < seatCount; index++) {
    const joined = joinSnapshot(state, `席位 ${index + 1}`)!;
    assert.equal(joined.seatId, index);
    state = joined.state;
  }
  assert.equal(joinSnapshot(state, "满座后尝试入座"), null);
  assert.equal(availableActions(state, 0).canStart, true);
  state = send(state, 0, { type: "start" });
  assert.deepEqual([state.primarySeatId, state.secondarySeatId], [null, null]);

  const order = state.seats.map(({ id }) => id);
  const snake = [...order, ...order.slice().reverse()];
  const board = geometry(map);
  for (const [step, seat] of snake.entries()) {
    const { vertexId, roadEdgeId } = placements[step];
    assert.equal(state.actor, seat);
    assert.equal(state.setupStep, step);
    state = send(state, seat, { type: "place-settlement", vertexId });
    const expectedHand = emptyCounts();
    if (step >= seatCount) {
      for (const tileId of board.vertices.get(vertexId)!.tiles) {
        const { terrain } = board.tiles.get(tileId)!;
        if (terrain !== "desert") expectedHand[terrain] += 1;
      }
    }
    assert.deepEqual(state.seats[seat].hand, expectedHand);
    state = send(state, seat, { type: "place-road", edgeId: roadEdgeId });
  }
  assert.equal(state.phase, "roll");
  assert.equal(Object.keys(state.buildings).length, 2 * seatCount);
  assert.equal(Object.keys(state.roads).length, 2 * seatCount);
  return state;
}

function playerView(state: Snapshot, seat: SeatId) {
  const view = projectView(state, seat, 1_000);
  if (view.viewer !== "player") assert.fail(`Missing private view for seat ${seat}`);
  return view;
}

function fund(state: Snapshot, seat: SeatId, cost: Bundle) {
  for (const resource of RESOURCES) {
    const missing = Math.max(0, (cost[resource] ?? 0) - state.seats[seat].hand[resource]);
    assert.ok(state.bank[resource] >= missing);
    state.bank[resource] -= missing;
    state.seats[seat].hand[resource] += missing;
  }
}

test("the catalog offers eight maps per rule set and eight distinct seat markers", () => {
  assert.equal(new Set(PLAYABLE_MAPS.map(({ id }) => id)).size, 24);
  assert.equal(PLAYABLE_MAPS.length, 24);
  assert.equal(new Set(SEAT_STYLES.map(({ color }) => color)).size, 8);
  assert.equal(new Set(SEAT_STYLES.map(({ symbol }) => symbol)).size, 8);
  assert.deepEqual(mapsForSeats(5), mapsForSeats(6));
  assert.deepEqual(mapsForSeats(7), mapsForSeats(8));
  assert.throws(() => createSnapshot(mapsForSeats(4)[0], "房主", input(), 8), /Map does not match/);
});

for (const seats of SIZES) {
  test(`${seats} seats complete snake setup on all eight maps and rotate through every seat`, () => {
    const maps = mapsForSeats(seats);
    assert.equal(maps.length, 8);
    for (const map of maps) {
      const expectedRulesId = seats === 4 ? "base_4" : seats <= 6 ? "paired_2025" : "house_37_v1";
      const quota = QUOTAS[expectedRulesId];
      assert.equal(map.rulesId, expectedRulesId);
      assert.equal(map.tiles.length, quota.tiles);
      assert.equal(map.tiles.filter(({ terrain }) => terrain === "desert").length, quota.deserts);
      assert.equal(map.ports.length, quota.ports);
      assert.equal(islandResourceLimit(map.rulesId), quota.bank);
      const profile = templates.profiles[expectedRulesId];
      const board = geometry(map);
      assert.equal(board.tiles.size, map.tiles.length);
      for (const resource of RESOURCES) {
        assert.equal(map.tiles.filter(({ terrain }) => terrain === resource).length, profile.terrains[resource]);
      }
      assert.deepEqual(map.tiles.flatMap(({ number }) => number === null ? [] : [number]).sort((a, b) => a - b),
        [...profile.numberTokens].sort((a, b) => a - b));
      for (const edge of board.edges.values()) {
        assert.ok(edge.tiles.filter(id => [6, 8].includes(board.tiles.get(id)!.number ?? 0)).length < 2);
      }
      for (const port of map.ports) {
        const edge = board.edges.get(port.edgeId)!;
        assert.deepEqual(edge.tiles, [port.tileId]);
        assert.deepEqual(edge.vertices.slice().sort(), port.vertexIds.slice().sort());
      }

      let state = openTable(seats, map);
      assert.equal(state.map.templateVersion, map.templateVersion);
      assert.notEqual(state.map, map);
      assert.equal(state.deck.length, quota.cards.reduce<number>((sum, quantity) => sum + quantity, 0));
      assert.deepEqual(CARD_KINDS.map((kind) => state.deck.filter((card) => card === kind).length), quota.cards);
      for (const resource of RESOURCES) {
        assert.equal(state.bank[resource] + state.seats.reduce((sum, seat) => sum + seat.hand[resource], 0), quota.bank);
      }

      const offset = OFFSET[seats];
      for (const { id: primary } of state.seats) {
        const partner = offset === null ? null : ((primary + offset) % seats) as SeatId;
        assert.deepEqual([state.turn, state.actor, state.primarySeatId, state.secondarySeatId, state.turnRole],
          [primary + 1, primary, primary, partner, "primary"]);
        assert.equal(availableActions(state, primary).canRoll, true);
        if (partner !== null) refuse(state, partner, { type: "roll" }, "not-allowed");
        state = send(state, primary, { type: "roll" });
        const { phaseId, roll, bank } = state;
        state = send(state, primary, { type: "end-turn" });
        if (partner !== null) {
          assert.deepEqual([state.phase, state.actor, state.turnRole, state.turn, state.phaseId],
            ["action", partner, "partner", primary + 1, phaseId + 1]);
          assert.deepEqual(state.roll, roll);
          assert.deepEqual(state.bank, bank);
          assert.equal(availableActions(state, partner).canRoll, false);
          refuse(state, partner, { type: "roll" }, "not-allowed");
          refuse(state, partner, { type: "end-turn" }, "stale-phase", phaseId);
          state = send(state, partner, { type: "end-turn" });
        }
        assert.equal(state.phase, "roll");
      }
      assert.deepEqual([state.actor, state.turn], [0, seats + 1]);
    }
  });
}

for (const seats of [7, 8] as const) {
  test(`${seats} seats use pausable 90 and 45 second soft deadlines`, () => {
    let state = send(openTable(seats), 0, { type: "roll" }, input(5_000));
    assert.equal(state.deadlineAt, 95_000);
    state = send(state, 0, { type: "end-turn" }, input(100_000));
    const partner = OFFSET[seats];
    assert.equal(state.deadlineAt, 145_000);
    state = send(state, 0, { type: "pause" }, input(115_000));
    assert.equal(state.pausedRemainingMs, 30_000);
    assert.equal(availableActions(state, partner).canEnd, false);
    refuse(state, partner, { type: "end-turn" }, "not-allowed");
    state = send(state, 0, { type: "resume" }, input(200_000));
    assert.equal(state.deadlineAt, 230_000);
    state = send(state, partner, { type: "end-turn" }, input(240_000));
    assert.equal(state.actor, 1);
    assert.equal(state.phase, "roll");
  });
}

test("the partner can build and trade at a port, and only the primary can initiate player trades", () => {
  const map = mapsForSeats(8)[0];
  const port = map.ports.find(({ resource }) => resource === "wood")!;
  const placements = example(map);
  placements[4] = { vertexId: port.vertexIds[0], roadEdgeId: port.edgeId };
  let state = send(openTable(8, map, placements), 0, { type: "roll" });
  fund(state, 0, { wood: 2 });
  fund(state, 4, { brick: 1 });
  const offer = { type: "offer-trade", give: { wood: 1 }, want: { brick: 1 } } as const;
  refuse(state, 4, offer, "trade-unavailable");
  state = send(state, 0, offer);
  const accepted = { type: "respond-trade", offerId: state.marketOffer!.id, revision: 1, response: "accept" } as const;
  assert.equal(playerView(state, 7).you.marketOffer?.id, accepted.offerId);
  state = send(state, 4, accepted);
  state = send(state, 0, { type: "confirm-trade", offerId: accepted.offerId, revision: 1, partnerSeatId: 4 });
  state = send(state, 0, offer);
  const pending = { ...accepted, offerId: state.marketOffer!.id };
  const previousPhaseId = state.phaseId;
  state = send(state, 0, { type: "end-turn" });
  assert.equal(state.marketOffer, undefined);
  refuse(state, 7, pending, "stale-phase", previousPhaseId);
  refuse(state, 7, pending, "trade-unavailable");
  refuse(state, 4, offer, "trade-unavailable");
  const actions = playerView(state, 4).you.actions;
  assert.equal(actions.canTrade, false);
  assert.equal(actions.canBankTrade, true);
  assert.equal(actions.bankRates.wood, 2);
  assert.equal(actions.bankRates.brick, 4);
  refuse(state, 0, { type: "bank-trade", give: "wood", want: "ore" }, "not-allowed");
  fund(state, 4, { wood: 2, brick: 4 });
  const hand = state.seats[4].hand;
  state = send(state, 4, { type: "bank-trade", give: "wood", want: "ore" });
  state = send(state, 4, { type: "bank-trade", give: "brick", want: "grain" });
  assert.deepEqual(state.seats[4].hand, {
    ...hand, wood: hand.wood - 2, brick: hand.brick - 4, ore: hand.ore + 1, grain: hand.grain + 1,
  });
  fund(state, 4, { grain: 2, ore: 3 });
  state = send(state, 4, { type: "upgrade-city", vertexId: port.vertexIds[0] });
  assert.deepEqual(state.buildings[port.vertexIds[0]], { seat: 4, kind: "city" });
});

test("each personal opportunity has its own development-card purchase and play limits", () => {
  let state = send(openTable(5), 0, { type: "roll" });
  state.deck = ["road-building", "monopoly", "knight", "year-of-plenty"];
  function buy(seat: SeatId) {
    fund(state, seat, { wool: 1, grain: 1, ore: 1 });
    state = send(state, seat, { type: "buy-development" });
    const card = state.seats[seat].development.at(-1)!;
    assert.equal(card.boughtTurn, state.turn);
    assert.equal(availableActions(state, seat).playCardIds.includes(card.id), false);
    return card;
  }

  const roads = buy(0);
  const monopoly = buy(0);
  refuse(state, 0, { type: "play-development", cardId: roads.id }, "card-unavailable");
  state = send(state, 0, { type: "end-turn" });
  const knight = buy(3);
  const plenty = buy(3);
  refuse(state, 3, { type: "play-development", cardId: knight.id }, "card-unavailable");
  assert.notEqual(roads.actionTurnId, knight.actionTurnId);
  state = send(state, 3, { type: "end-turn" });

  state = send(state, 1, { type: "roll" });
  state = send(state, 1, { type: "end-turn" });
  state = send(state, 4, { type: "end-turn" });
  state = send(state, 2, { type: "roll" });
  state = send(state, 2, { type: "end-turn" });
  assert.deepEqual(availableActions(state, 0).playCardIds, [roads.id, monopoly.id]);
  state = send(state, 0, { type: "play-development", cardId: roads.id });
  assert.equal(state.phase, "free-roads");
  state = migrateIslandSnapshot(JSON.parse(JSON.stringify(state)));
  const edgeId = availableActions(state, 0).roads[0];
  state = send(state, 0, { type: "place-road", edgeId });
  assert.equal(state.roads[edgeId], 0);
  state = send(state, 0, { type: "skip-free-roads" });
  assert.deepEqual([state.phase, state.actor, state.turnRole], ["action", 0, "partner"]);
  refuse(state, 0, { type: "play-development", cardId: monopoly.id, resource: "wood" }, "card-unavailable");
  state = send(state, 0, { type: "end-turn" });

  assert.deepEqual([state.phase, state.actor, state.turnRole], ["roll", 3, "primary"]);
  assert.deepEqual(availableActions(state, 3).playCardIds, [knight.id, plenty.id]);
  state = send(state, 3, { type: "play-development", cardId: knight.id });
  assert.equal(state.phase, "robber");
  const tile = state.map.tiles.find(({ id }) => id !== state.robberTileId
    && geometry(state.map).tileVertices.get(id)!.every((vertex) => !state.buildings[vertex]))!;
  state = send(state, 3, { type: "move-robber", tileId: tile.id });
  assert.equal(state.phase, "roll");
  state = send(state, 3, { type: "roll" });
  refuse(state, 3, { type: "play-development", cardId: plenty.id, resources: ["wood", "grain"] }, "card-unavailable");
});

function arrangeNinePoints(state: Snapshot, seat: SeatId) {
  const [[city], [settlement]] = Object.entries(state.buildings).filter(([, building]) => building.seat === seat);
  state.buildings[city].kind = "city";
  state.awards = { longestRoad: seat, largestArmy: seat };
  state.seats[seat].development.push(
    { id: "hidden-1", kind: "victory-point", boughtTurn: 0 },
    { id: "hidden-2", kind: "victory-point", boughtTurn: 0 },
  );
  return settlement;
}

test("a primary's freshly bought victory point ends the game before the partner acts", () => {
  let state = send(openTable(6), 0, { type: "roll" });
  arrangeNinePoints(state, 0);
  state.deck = ["victory-point"];
  fund(state, 0, { wool: 1, grain: 1, ore: 1 });
  state = send(state, 0, { type: "buy-development" });
  assert.deepEqual(state.winner, { seatId: 0, score: 10 });
  assert.deepEqual([state.phase, state.turnRole, state.deadlineAt], ["finished", "primary", null]);
  refuse(state, 3, { type: "end-turn" }, "not-allowed");
});

test("a partner can win in their own action phase by upgrading a city", () => {
  let state = send(openTable(7), 0, { type: "roll" });
  const vertexId = arrangeNinePoints(state, 3);
  fund(state, 3, { grain: 2, ore: 3 });
  refuse(state, 3, { type: "upgrade-city", vertexId }, "not-allowed");
  state = send(state, 0, { type: "end-turn" });
  assert.equal(state.winner, null);
  state = send(state, 3, { type: "upgrade-city", vertexId });
  assert.deepEqual(state.winner, { seatId: 3, score: 10 });
  assert.deepEqual([state.phase, state.turnRole, state.deadlineAt], ["finished", "partner", null]);
});

test("a partner reaching ten points through the knight award wins immediately", () => {
  let state = send(openTable(8), 0, { type: "roll" });
  arrangeNinePoints(state, 4);
  state.awards.largestArmy = null;
  const partner = state.seats[4];
  partner.knights = 2;
  partner.development.push(
    { id: "hidden-3", kind: "victory-point", boughtTurn: 0 },
    { id: "third-knight", kind: "knight", boughtTurn: 0 },
  );
  state = send(state, 0, { type: "end-turn" });
  assert.equal(state.winner, null);
  state = send(state, 4, { type: "play-development", cardId: "third-knight" });
  assert.deepEqual(state.winner, { seatId: 4, score: 10 });
  assert.deepEqual([state.phase, state.awards.largestArmy, state.returnPhase], ["finished", 4, null]);
});

test("seat roles are public while opposing cards and the deck remain private", () => {
  let state = send(openTable(8), 0, { type: "roll" });
  state = send(state, 0, { type: "end-turn" });
  state.seats[6].hand = { ...emptyCounts(), wood: 2 };
  state.seats[7].hand = { ...emptyCounts(), ore: 2 };
  state.seats[6].development = [{ id: "private-six", kind: "knight", boughtTurn: 0 }];
  state.seats[7].development = [{ id: "private-seven", kind: "victory-point", boughtTurn: 0 }];
  const swapped = structuredClone(state);
  [swapped.seats[6].hand, swapped.seats[7].hand] = [swapped.seats[7].hand, swapped.seats[6].hand];
  [swapped.seats[6].development, swapped.seats[7].development] = [swapped.seats[7].development, swapped.seats[6].development];
  swapped.deck.reverse();
  for (const recipient of [null, 0, 4, 5] as const) {
    const view = projectView(state, recipient, 1_000);
    assert.deepEqual([view.gameKind, view.seatCount, view.rulesId, view.primarySeatId, view.secondarySeatId, view.turnRole],
      ["island", 8, "house_37_v1", 0, 4, "partner"]);
    assert.equal(JSON.stringify(view), JSON.stringify(projectView(swapped, recipient, 1_000)));
    assert.equal(Object.hasOwn(view, "deck"), false);
    assert.equal(Object.hasOwn(view, "you"), recipient !== null);
  }
  assert.equal(playerView(state, 7).you.development[0].id, "private-seven");
  assert.equal(playerView(state, 7).you.hiddenPoints, 1);
});

test("a paused V1 four-seat save resumes with its recorded turn and purchase restriction", () => {
  // Captured after seat 1 bought a knight on turn 2 in the four-seat release.
  const { rulesId, ...map } = mapsForSeats(4)[0];
  const seats = [0, 1, 2, 3] as const;
  const order = [...seats, ...seats.slice().reverse()];
  const placements = example(mapsForSeats(4)[0]);
  const hands = [
    { ...emptyCounts(), wood: 2, brick: 2, ore: 1 }, { ...emptyCounts(), wood: 1, brick: 1 },
    { ...emptyCounts(), wood: 1, grain: 1, ore: 1 }, { ...emptyCounts(), wool: 1, grain: 1, ore: 1 },
  ];
  const knight = { id: "legacy-25", kind: "knight", boughtTurn: 2 };
  const saved = {
    schemaVersion: 1, rulesId, rulesVersion: 1, gameId: "legacy-1", version: 26, map,
    seats: seats.map((id) => ({
      id, name: id === 0 ? "旧房主" : `旧玩家${id + 1}`, hand: hands[id], development: id === 1 ? [knight] : [],
      knights: 0, roadLength: 1, playedDevelopmentTurn: null,
    })),
    phase: "action", phaseId: 21, actor: 1, turn: 2, setupStep: null, setupVertex: null,
    deadlineAt: null, pausedRemainingMs: 88_000,
    buildings: Object.fromEntries(placements.map(({ vertexId }, step) => [vertexId, { seat: order[step], kind: "settlement" }])),
    roads: Object.fromEntries(placements.map(({ roadEdgeId }, step) => [roadEdgeId, order[step]])),
    robberTileId: "t:2,-1", bank: { wood: 15, brick: 16, wool: 18, grain: 17, ore: 16 },
    deck: CARD_KINDS.flatMap((kind, index) => Array(QUOTAS.base_4.cards[index]).fill(kind)), deckCursor: 1,
    roll: { id: "legacy-23", dice: [2, 2], seatId: 1, turn: 2 }, discards: {}, offers: [], returnPhase: null,
    freeRoadsRemaining: 0, awards: { longestRoad: null, largestArmy: null }, lastTheft: null, winner: null,
    event: { kind: "pause", seatId: 0 },
  };
  let state = migrateIslandSnapshot(JSON.parse(JSON.stringify(saved)));
  assert.deepEqual([state.gameKind, state.schemaVersion, state.seatCount, state.rulesId], ["island", 2, 4, "base_4"]);
  assert.deepEqual([state.primarySeatId, state.secondarySeatId, state.turnRole], [1, null, "primary"]);
  assert.deepEqual([state.gameId, state.version, state.phaseId, state.turn], [saved.gameId, 26, 21, 2]);
  assert.deepEqual(state.bank, saved.bank);
  assert.deepEqual(state.roll, saved.roll);
  assert.deepEqual(state.deck, saved.deck);
  assert.equal(state.deckCursor, saved.deckCursor);
  assert.deepEqual(state.seats, saved.seats);
  assert.deepEqual(playerView(state, 1).you.development, [knight]);

  state = send(state, 0, { type: "resume" }, input(12_000));
  assert.equal(state.deadlineAt, 100_000);
  refuse(state, 1, { type: "play-development", cardId: knight.id }, "card-unavailable");
  state = send(state, 1, { type: "end-turn" });
  for (const seat of [2, 3, 0] as const) {
    state = send(state, seat, { type: "roll" });
    state = send(state, seat, { type: "end-turn" });
  }
  assert.equal(state.turn, 6);
  assert.deepEqual(availableActions(state, 1).playCardIds, [knight.id]);
  state = send(state, 1, { type: "play-development", cardId: knight.id });
  assert.equal(state.phase, "robber");
  assert.equal(state.seats[1].knights, 1);
  assert.throws(() => migrateIslandSnapshot({ ...saved, schemaVersion: 3 }), /Unsupported island snapshot/);
});
