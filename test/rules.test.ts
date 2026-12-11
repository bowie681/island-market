import assert from "node:assert/strict";
import { test } from "node:test";
import { geometry, mapsForSeats } from "../src/shared/maps";
import { countCards, emptyCounts, RESOURCES } from "../src/shared/model";
import type { Bundle, DevelopmentKind, SeatId } from "../src/shared/model";
import type { Action, ErrorCode } from "../src/shared/protocol";
import { projectView } from "../src/game/projection";
import { applyCommand, availableActions, createSnapshot, joinSnapshot, longestRoad } from "../src/game/rules";
import type { RuleInput, Snapshot } from "../src/game/rules";
import templates from "../island-maps.json" with { type: "json" };

const SEATS: SeatId[] = [0, 1, 2, 3];
const FOUR_SEAT_MAPS = mapsForSeats(4);
let counter = 0;
function input(values: number[] = [], now = 1_000): RuleInput {
  return {
    now,
    random: {
      id: () => `test-${++counter}`,
      int: (max) => {
        const value = values.shift() ?? 0;
        assert.ok(value >= 0 && value < max);
        return value;
      },
    },
  };
}
function command(state: Snapshot, action: Action, phaseId = state.phaseId) {
  return { type: "command" as const, id: `intent-${++counter}`, gameId: state.gameId, phaseId, action };
}
function send(state: Snapshot, seat: SeatId, action: Action, context = input(), phaseId = state.phaseId) {
  const result = applyCommand(state, seat, command(state, action, phaseId), context);
  if (!result.ok) assert.fail(`${action.type}: ${result.error}`);
  return result.state;
}
function refuse(state: Snapshot, seat: SeatId, action: Action, error: ErrorCode, phaseId = state.phaseId) {
  assert.deepEqual(applyCommand(state, seat, command(state, action, phaseId), input()), { ok: false, error });
}
function lobby(map = FOUR_SEAT_MAPS[0]) {
  let state = createSnapshot(map, "席一", input());
  for (const seatId of SEATS.slice(1)) {
    const joined = joinSnapshot(state, `席位 ${seatId + 1}`)!;
    assert.equal(joined.seatId, seatId);
    state = joined.state;
  }
  return state;
}
function opening(map = FOUR_SEAT_MAPS[0]) {
  let state = send(lobby(map), 0, { type: "start" });
  const example = templates.maps.find(({ id }) => id === map.id)!.checks.openingExample;
  for (const [step, placement] of example.entries()) {
    const actor = ([0, 1, 2, 3, 3, 2, 1, 0] as const)[step];
    assert.equal(state.actor, actor);
    state = send(state, actor, { type: "place-settlement", vertexId: placement.vertexId });
    state = send(state, actor, { type: "place-road", edgeId: placement.roadEdgeId });
  }
  return state;
}
function give(state: Snapshot, seat: SeatId, bundle: Bundle) {
  for (const resource of RESOURCES) {
    const amount = bundle[resource] ?? 0;
    assert.ok(state.bank[resource] >= amount);
    state.bank[resource] -= amount;
    state.seats[seat].hand[resource] += amount;
  }
}
function verifySupply(state: Snapshot) {
  for (const resource of RESOURCES) {
    assert.equal(state.bank[resource] + state.seats.reduce((sum, seat) => sum + seat.hand[resource], 0), 19);
    assert.ok(state.bank[resource] >= 0);
  }
}

test("eight independent four-seat maps have usable ports and eight legal opening placements", () => {
  assert.equal(FOUR_SEAT_MAPS.length, 8);
  for (const map of FOUR_SEAT_MAPS) {
    const board = geometry(map);
    const checks = templates.maps.find(({ id }) => id === map.id)!.checks;
    assert.equal(board.vertices.size, checks.vertices);
    assert.equal(board.edges.size, checks.edges);
    assert.equal(map.ports.length, 9);
    for (const port of map.ports) {
      const edge = board.edges.get(port.edgeId)!;
      assert.deepEqual([...edge.vertices].sort(), [...port.vertexIds].sort());
      assert.deepEqual(edge.tiles, [port.tileId]);
    }
    const state = opening(map);
    assert.equal(state.phase, "roll");
    assert.equal(state.actor, 0);
    assert.equal(state.turn, 1);
    assert.equal(state.deck.length, 25);
    assert.equal(Object.keys(state.buildings).length, 8);
    assert.equal(Object.keys(state.roads).length, 8);
    for (const seat of state.seats) {
      assert.ok(countCards(seat.hand) >= 1 && countCards(seat.hand) <= 3);
      assert.equal(projectView(state, null, 1_000).seats[seat.id].score, 2);
    }
    verifySupply(state);
  }
});

test("illegal actor, premature start, wrong phase and invalid adjacency preserve the committed state", () => {
  const state = createSnapshot(FOUR_SEAT_MAPS[0], "席一", input());
  refuse(state, 0, { type: "start" }, "not-ready");
  const start = send(lobby(), 0, { type: "start" });
  const vertexId = availableActions(start, 0).settlements[0];
  const saved = structuredClone(start);
  refuse(start, 1, { type: "place-settlement", vertexId }, "not-allowed");
  assert.deepEqual(start, saved);
  const road = send(start, 0, { type: "place-settlement", vertexId });
  const edgeId = availableActions(road, 0).roads[0];
  refuse(road, 0, { type: "place-road", edgeId }, "stale-phase", start.phaseId);
  const next = send(road, 0, { type: "place-road", edgeId });
  const neighbor = geometry(start.map).vertices.get(vertexId)!.neighbors[0];
  refuse(next, 1, { type: "place-settlement", vertexId: neighbor }, "invalid-location");
});

test("production respects city yield, robber blocking and both forms of shortage", () => {
  let state = opening();
  state.buildings = {};
  const producing = state.map.tiles.find((tile) => tile.terrain === "grain" && tile.number)!;
  const [a, b, c] = geometry(state.map).tileVertices.get(producing.id)!;
  state.buildings[a] = { seat: 0, kind: "city" };
  state.buildings[b] = { seat: 0, kind: "settlement" };
  const die = Math.max(1, producing.number! - 6);
  const roll = input([die - 1, producing.number! - die - 1]);
  const before = state.seats[0].hand.grain;
  const produced = send(state, 0, { type: "roll" }, roll);
  assert.equal(produced.seats[0].hand.grain - before, 3);
  verifySupply(produced);

  state.robberTileId = producing.id;
  assert.equal(send(state, 0, { type: "roll" }, input([die - 1, producing.number! - die - 1])).seats[0].hand.grain, before);
  state.robberTileId = state.map.robberStartTileId;
  give(state, 3, { grain: state.bank.grain - 1 });
  const short = send(state, 0, { type: "roll" }, input([die - 1, producing.number! - die - 1]));
  assert.equal(short.seats[0].hand.grain - before, 1);
  assert.equal(short.bank.grain, 0);
  state.buildings[c] = { seat: 1, kind: "settlement" };
  const shared = send(state, 0, { type: "roll" }, input([die - 1, producing.number! - die - 1]));
  assert.equal(shared.seats[0].hand.grain, before);
  assert.equal(shared.seats[1].hand.grain, state.seats[1].hand.grain);
  assert.equal(shared.bank.grain, 1);
  verifySupply(shared);
});

test("seven freezes separate discard requests and robber theft is private to both parties", () => {
  let state = opening();
  for (const seat of [1, 2] as const) give(state, seat, { wood: 9 - countCards(state.seats[seat].hand) });
  state = send(state, 0, { type: "roll" }, input([2, 3]));
  assert.equal(state.phase, "discard");
  const { phaseId } = state;
  const first = state.discards[1]!;
  const second = state.discards[2]!;
  assert.equal(first.count, 4);
  assert.equal(second.count, 4);
  refuse(state, 2, { type: "discard", requestId: first.id, cards: { wood: 4 } }, "invalid-discard");
  state = send(state, 1, { type: "discard", requestId: first.id, cards: { wood: 4 } }, input(), phaseId);
  assert.equal(state.phaseId, phaseId);
  state = send(state, 2, { type: "discard", requestId: second.id, cards: { wood: 4 } }, input(), phaseId);
  assert.equal(state.phase, "robber");
  const [vertex] = Object.entries(state.buildings).find(([, building]) => building.seat === 1)!;
  const tileId = geometry(state.map).vertices.get(vertex)!.tiles.find((id) => id !== state.robberTileId)!;
  state = send(state, 0, { type: "move-robber", tileId });
  assert.equal(state.phase, "steal");
  state = send(state, 0, { type: "steal", targetSeatId: 1 }, input([0]));
  assert.equal(state.phase, "action");
  const mover = projectView(state, 0, 1000);
  const victim = projectView(state, 1, 1000);
  const bystander = projectView(state, 2, 1000);
  const screen = projectView(state, null, 1000);
  assert.equal(mover.viewer === "player" && mover.you.lastTheft?.resource, "wood");
  assert.equal(victim.viewer === "player" && victim.you.lastTheft?.resource, "wood");
  assert.equal(bystander.viewer === "player" && bystander.you.lastTheft, null);
  assert.equal(Object.hasOwn(screen, "you"), false);
  assert.deepEqual(screen.event, { kind: "steal", seatId: 0, targetSeatId: 1 });
  verifySupply(state);
});

test("offer revision prevents stale confirmation, simultaneous decisions settle at most once", () => {
  let state = opening();
  state.phase = "action";
  give(state, 0, { wood: 2 });
  give(state, 1, { brick: 2 });
  const draft = { type: "offer-trade", targetSeatId: 1, give: { wood: 1 }, want: { brick: 1 } } as const;
  state = send(state, 0, draft);
  const offer = state.offers[0];
  state = send(state, 0, { ...draft, give: { wood: 2 }, replace: { offerId: offer.id, revision: offer.revision } });
  const accept = { type: "respond-trade", offerId: offer.id, revision: 2, response: "accept" } as const;
  refuse(state, 1, { ...accept, revision: 1 }, "trade-unavailable");
  refuse(state, 2, accept, "trade-unavailable");
  const spectator = projectView(state, 2, 1000);
  assert.equal(spectator.viewer === "player" && spectator.you.offers.length, 0);
  const next = send(state, 1, accept);
  assert.equal(next.seats[0].hand.wood, state.seats[0].hand.wood - 2);
  assert.equal(next.seats[1].hand.brick, state.seats[1].hand.brick - 1);
  refuse(next, 0, { ...accept, response: "cancel" }, "trade-unavailable");
  refuse(next, 1, accept, "trade-unavailable");
  verifySupply(next);
});

test("broadcast offers collect private responses and settle only with the maker's selected partner", () => {
  let state = opening();
  state.phase = "action";
  give(state, 0, { wood: 2 });
  give(state, 1, { brick: 2 });
  give(state, 2, { brick: 2 });
  const draft = { type: "offer-trade", give: { wood: 1 }, want: { brick: 1 } } as const;
  state = send(state, 0, draft);
  const offer = state.marketOffer!;
  for (const seat of SEATS) {
    const view = projectView(state, seat, 1000);
    assert(view.viewer === "player");
    assert.deepEqual(view.you.marketOffer, offer);
    assert.deepEqual(view.you.offers, []);
  }
  assert(!JSON.stringify(projectView(state, null, 1000)).includes(offer.id));
  const terms = { offerId: offer.id, revision: offer.revision };
  const accept = { type: "respond-trade", ...terms, response: "accept" } as const;
  const confirm = { type: "confirm-trade", ...terms, partnerSeatId: 2 } as const;
  const hands = state.seats.map(seat => seat.hand);
  refuse(state, 0, accept, "trade-unavailable");
  refuse(state, 1, { ...accept, response: "cancel" }, "trade-unavailable");
  refuse(state, 0, confirm, "trade-unavailable");
  state = send(send(state, 1, accept), 2, accept);
  assert.deepEqual(state.seats.map(seat => seat.hand), hands);
  const host = projectView(state, 0, 1000), second = projectView(state, 2, 1000), bystander = projectView(state, 3, 1000);
  assert(host.viewer === "player" && second.viewer === "player" && bystander.viewer === "player");
  assert.deepEqual(host.you.marketOffer?.responses, { 1: "accept", 2: "accept" });
  assert.deepEqual(second.you.marketOffer?.responses, { 2: "accept" });
  assert.deepEqual(bystander.you.marketOffer?.responses, {});
  const screen = projectView(state, null, 1000);
  assert(screen.viewer === "public");
  assert.deepEqual(screen.tableOffer, { from: 0, give: { wood: 1 }, want: { brick: 1 } });
  assert(screen.seats.every(seat => !("hand" in seat)));
  refuse(state, 1, confirm, "trade-unavailable");
  state = send(state, 0, confirm);
  assert.equal(state.marketOffer, undefined);
  assert.deepEqual(state.seats[0].hand, { ...hands[0], wood: hands[0].wood - 1, brick: hands[0].brick + 1 });
  assert.deepEqual(state.seats[1].hand, hands[1]);
  assert.deepEqual(state.seats[2].hand, { ...hands[2], wood: hands[2].wood + 1, brick: hands[2].brick - 1 });
  assert.deepEqual(state.event, { kind: "trade", seatId: 0, targetSeatId: 2 });
  refuse(state, 0, { ...confirm, partnerSeatId: 1 }, "trade-unavailable");
  verifySupply(state);
});

test("withdrawal, revised terms, expired turns and hand balances govern market consent", () => {
  let state = lobby();
  state.actor = state.primarySeatId = 0;
  state.turn = 1;
  state.phase = "action";
  give(state, 0, { wood: 2 });
  give(state, 1, { brick: 1 });
  const draft = { type: "offer-trade", give: { wood: 1 }, want: { brick: 1 } } as const;
  state = send(state, 0, draft);
  const key = { offerId: state.marketOffer!.id, revision: 1 };
  const accept = { type: "respond-trade", ...key, response: "accept" } as const;
  const confirm = { type: "confirm-trade", ...key, partnerSeatId: 1 } as const;
  refuse(state, 0, draft, "trade-unavailable");
  refuse(state, 2, accept, "trade-unavailable");
  for (const response of ["accept", "decline"] as const) {
    state = send(state, 1, { ...accept, response });
    state = send(state, 1, { ...accept, response: "pending" });
    assert.deepEqual(state.marketOffer?.responses, {});
    refuse(state, 0, confirm, "trade-unavailable");
    refuse(state, 1, { ...accept, response: "pending" }, "trade-unavailable");
  }
  refuse(state, 0, confirm, "trade-unavailable");
  state = send(state, 1, accept);
  state = send(state, 0, { ...draft, give: { wood: 2 }, replace: key });
  assert.equal(state.marketOffer?.revision, 2);
  assert.deepEqual(state.marketOffer?.responses, {});
  refuse(state, 0, confirm, "trade-unavailable");
  refuse(state, 1, accept, "trade-unavailable");
  refuse(state, 0, { ...confirm, revision: 2 }, "trade-unavailable");
  state = send(state, 1, { ...accept, revision: 2 });
  for (const [seat, resource] of [[0, "wood"], [1, "brick"]] as const) {
    const short = structuredClone(state);
    short.seats[seat].hand[resource] = 0;
    refuse(short, 0, { ...confirm, revision: 2 }, "trade-unavailable");
  }
  const canceled = send(state, 0, { ...accept, revision: 2, response: "cancel" });
  assert.equal(canceled.marketOffer, undefined);
  const ended = send(state, 0, { type: "end-turn" });
  assert.equal(ended.marketOffer, undefined);
  refuse(ended, 0, { ...confirm, revision: 2 }, "stale-phase", state.phaseId);
});

test("port ratios use only the owned vertices, city replaces a settlement, and timers pause absolutely", () => {
  let state = opening();
  state = send(state, 0, { type: "pause" }, input([], 4_000));
  assert.equal(state.deadlineAt, null);
  assert.equal(state.pausedRemainingMs, 42_000);
  refuse(state, 0, { type: "roll" }, "not-allowed");
  state = send(state, 0, { type: "resume" }, input([], 100_000));
  assert.equal(state.deadlineAt, 142_000);
  state.phase = "action";
  const port = state.map.ports.find((p) => p.resource === "grain")!;
  const vertexId = port.vertexIds[0];
  state.buildings[vertexId] = { seat: 0, kind: "settlement" };
  give(state, 0, { grain: 4, ore: 3 });
  assert.equal(availableActions(state, 0).bankRates.grain, 2);
  assert.equal(availableActions(state, 1).bankRates.grain, 4);
  state = send(state, 0, { type: "bank-trade", give: "grain", want: "ore" });
  state = send(state, 0, { type: "upgrade-city", vertexId });
  assert.deepEqual(state.buildings[vertexId], { seat: 0, kind: "city" });
  verifySupply(state);
});

function addDevelopment(state: Snapshot, kind: DevelopmentKind, boughtTurn = 0): string {
  const id = `development-${++counter}`;
  state.seats[0].development.push({ id, kind, boughtTurn });
  return id;
}

test("all development effects, one play per turn, and freshly bought hidden point victory", () => {
  let state = opening();
  const fresh = addDevelopment(state, "knight", 1);
  refuse(state, 0, { type: "play-development", cardId: fresh }, "card-unavailable");
  const knight = addDevelopment(state, "knight");
  const monopoly = addDevelopment(state, "monopoly");
  state.seats[0].knights = 2;
  state = send(state, 0, { type: "play-development", cardId: knight });
  assert.equal(state.phase, "robber");
  assert.equal(state.awards.largestArmy, 0);
  const safeTile = state.map.tiles.find((tile) => tile.id !== state.robberTileId
    && geometry(state.map).tileVertices.get(tile.id)!.every((id) => !state.buildings[id]))!;
  state = send(state, 0, { type: "move-robber", tileId: safeTile.id });
  assert.equal(state.phase, "roll");
  refuse(state, 0, { type: "play-development", cardId: monopoly, resource: "wood" }, "card-unavailable");

  state.turn = 5;
  give(state, 1, { wood: 3 });
  give(state, 2, { wood: 3 });
  state = send(state, 0, { type: "play-development", cardId: monopoly, resource: "wood" });
  assert.equal(state.seats.slice(1).reduce((sum, seat) => sum + seat.hand.wood, 0), 0);

  state.turn = 9;
  const plenty = addDevelopment(state, "year-of-plenty");
  const before = state.seats[0].hand.grain;
  state = send(state, 0, { type: "play-development", cardId: plenty, resources: ["grain", "grain"] });
  assert.equal(state.seats[0].hand.grain, before + 2);

  state.turn = 13;
  const crew = addDevelopment(state, "road-building");
  state = send(state, 0, { type: "play-development", cardId: crew });
  assert.equal(state.phase, "free-roads");
  state = send(state, 0, { type: "place-road", edgeId: availableActions(state, 0).roads[0] });
  state = send(state, 0, { type: "place-road", edgeId: availableActions(state, 0).roads[0] });
  assert.equal(state.phase, "roll");
  verifySupply(state);

  state.phase = "action";
  state.awards.longestRoad = 0;
  for (const [id, building] of Object.entries(state.buildings)) {
    if (building.seat === 0) state.buildings[id].kind = "city";
  }
  addDevelopment(state, "victory-point");
  state.deck = ["victory-point"];
  state.deckCursor = 0;
  give(state, 0, { wool: 1, grain: 1, ore: 1 });
  state = send(state, 0, { type: "buy-development" });
  assert.deepEqual(state.winner, { seatId: 0, score: 10 });
  assert.equal(state.phase, "finished");
  assert.equal(projectView(state, null, 1_000).seats[0].score, 8);
  assert.equal(state.seats[0].development.at(-1)!.boughtTurn, state.turn);
});

function path(state: Snapshot, length: number, exclude = new Set<string>()): string[] {
  const board = geometry(state.map);
  function extend(vertex: string, edges: string[], vertices: Set<string>): string[] | null {
    if (edges.length === length) return edges;
    for (const edgeId of board.vertices.get(vertex)!.edges) {
      if (exclude.has(edgeId)) continue;
      const next = board.edges.get(edgeId)!.vertices.find((id) => id !== vertex)!;
      if (vertices.has(next)) continue;
      const result = extend(next, [...edges, edgeId], new Set([...vertices, next]));
      if (result) return result;
    }
    return null;
  }
  for (const vertex of board.vertices.keys()) {
    const result = extend(vertex, [], new Set([vertex]));
    if (result) return result;
  }
  throw new Error("no such path");
}

test("road forks count a single trail, blockers cut continuation, and ties keep the incumbent", () => {
  let state = opening();
  state.phase = "action";
  state.buildings = {};
  state.roads = {};
  const board = geometry(state.map);
  const a = path(state, 5);
  const b = path(state, 5, new Set(a));
  for (const edge of a) state.roads[edge] = 0;
  for (const edge of b.slice(0, 4)) state.roads[edge] = 1;
  state.awards.longestRoad = 0;
  assert.equal(longestRoad(state, 0), 5);
  const middle = board.edges.get(a[1])!.vertices.find((vertex) => board.edges.get(a[2])!.vertices.includes(vertex))!;
  state.buildings[middle] = { seat: 1, kind: "settlement" };
  assert.equal(longestRoad(state, 0), 3);
  delete state.buildings[middle];

  state.actor = 1;
  give(state, 1, { wood: 1, brick: 1 });
  state = send(state, 1, { type: "place-road", edgeId: b[4] });
  assert.equal(state.seats[1].roadLength, 5);
  assert.equal(state.awards.longestRoad, 0);
  state.buildings[middle] = { seat: 1, kind: "settlement" };
  give(state, 1, { wood: 1, brick: 1 });
  const extension = availableActions(state, 1).roads[0];
  state = send(state, 1, { type: "place-road", edgeId: extension });
  assert.equal(state.awards.longestRoad, 1);

  state.roads = {};
  state.buildings = {};
  const junction = [...board.vertices.values()].find((vertex) => vertex.edges.length === 3)!;
  for (const edgeId of junction.edges) state.roads[edgeId] = 0;
  assert.equal(longestRoad(state, 0), 2);
});

test("raw observer and uninvolved player views are indistinguishable under hidden card swaps", () => {
  const state = opening();
  state.phase = "action";
  state.seats[1].hand = { ...emptyCounts(), wood: 5 };
  state.seats[2].hand = { ...emptyCounts(), ore: 5 };
  state.seats[1].development = [{ id: "private-a", kind: "knight", boughtTurn: 0 }];
  state.seats[2].development = [{ id: "private-b", kind: "victory-point", boughtTurn: 0 }];
  const alternate = structuredClone(state);
  [alternate.seats[1].hand, alternate.seats[2].hand] = [alternate.seats[2].hand, alternate.seats[1].hand];
  [alternate.seats[1].development, alternate.seats[2].development] = [alternate.seats[2].development, alternate.seats[1].development];
  alternate.deck.reverse();
  for (const recipient of [0, 3, null] as const) {
    assert.equal(JSON.stringify(projectView(state, recipient, 1_000)), JSON.stringify(projectView(alternate, recipient, 1_000)));
  }
});
