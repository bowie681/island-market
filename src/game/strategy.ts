import { geometry, PLAYABLE_MAPS } from "../shared/maps";
import { COSTS, RESOURCES } from "../shared/model";
import type { Bundle, PlayerView, Resource } from "../shared/model";
import type { Action } from "../shared/protocol";

const pips = (number: number | null) => number === null ? 0 : 6 - Math.abs(7 - number);

function boardFor(view: PlayerView) {
  return geometry(PLAYABLE_MAPS.find(({ id, templateVersion }) => view.mapId === id && view.templateVersion === templateVersion)!);
}

function production(view: PlayerView, vertexId: string): number {
  const board = boardFor(view);
  return board.vertices.get(vertexId)!.tiles.reduce((sum, id) => sum + pips(board.tiles.get(id)!.number), 0);
}

function topVertex(view: PlayerView, ids: string[]): string {
  return [...ids].sort((a, b) => production(view, b) - production(view, a))[0];
}

function roadChoice(view: PlayerView): string {
  const board = boardFor(view);
  function value(edgeId: string): number {
    return Math.max(...board.edges.get(edgeId)!.vertices.map((vertexId) => {
      const vertex = board.vertices.get(vertexId)!;
      const legalVillage = !view.buildings[vertexId] && vertex.neighbors.every((id) => !view.buildings[id]);
      const isNewVertex = vertex.edges.every((id) => view.roads[id] !== view.you.seatId);
      const freeNeighbors = vertex.neighbors.filter((id) => !view.buildings[id]).length;
      return (legalVillage && isNewVertex ? 30 + production(view, vertexId) : 0)
        + (isNewVertex ? freeNeighbors : 0);
    }));
  }
  return [...view.you.actions.roads].sort((a, b) => value(b) - value(a))[0];
}

export function chooseDiscard(view: PlayerView): Bundle {
  const remaining = { ...view.you.hand };
  const discard: Bundle = {};
  for (let index = 0; index < view.you.actions.discard!.count; index++) {
    const resource = [...RESOURCES].sort((a, b) => remaining[b] - remaining[a])[0];
    remaining[resource] -= 1;
    discard[resource] = (discard[resource] ?? 0) + 1;
  }
  return discard;
}

export function chooseRobber(view: PlayerView): string {
  const board = boardFor(view);
  function harm(id: string): number {
    const tile = board.tiles.get(id)!;
    return pips(tile.number) * (board.tileVertices.get(id) ?? []).reduce((score, vertexId) => {
      const building = view.buildings[vertexId];
      if (!building) return score;
      const weight = building.kind === "city" ? 2 : 1;
      return score + (building.seat === view.you.seatId ? -3 : 1) * weight;
    }, 0);
  }
  return [...view.you.actions.robberTiles].sort((a, b) => harm(b) - harm(a))[0];
}

function swapForCost(view: PlayerView, cost: Bundle, denied: Set<string>): Action | null {
  const { hand, actions } = view.you;
  const missing = RESOURCES.filter((resource) => (cost[resource] ?? 0) > hand[resource]);
  const shortBy = missing.reduce((sum, resource) => sum + (cost[resource] ?? 0) - hand[resource], 0);
  if (!shortBy) return null;
  const surplusSwaps = (resource: Resource) => Math.max(0, Math.floor((hand[resource] - (cost[resource] ?? 0)) / actions.bankRates[resource]));
  if (RESOURCES.reduce((sum, resource) => sum + surplusSwaps(resource), 0) < shortBy) return null;
  for (const want of missing) {
    const give = RESOURCES.find((resource) => surplusSwaps(resource) > 0 && !denied.has(`${resource}:${want}`));
    if (give) return { type: "bank-trade", give, want };
  }
  return null;
}

export function choosePartnerBankTrade(view: PlayerView, denied: Set<string>): Action | null {
  const { hand, actions } = view.you;
  if (view.turnRole !== "partner" || !actions.canBankTrade) return null;
  for (const want of [...RESOURCES].sort((a, b) => hand[a] - hand[b])) {
    const give = RESOURCES.find((resource) => resource !== want && hand[resource] >= actions.bankRates[resource]
      && hand[resource] - actions.bankRates[resource] >= hand[want] && !denied.has(`${resource}:${want}`));
    if (give) return { type: "bank-trade", give, want };
  }
  return null;
}

export function chooseAction(view: PlayerView, denied: Set<string>): Action {
  const { actions, seatId, hiddenPoints } = view.you;
  if (view.phase === "setup-settlement") return { type: "place-settlement", vertexId: topVertex(view, actions.settlements) };
  if (view.phase === "setup-road") return { type: "place-road", edgeId: roadChoice(view) };
  if (view.phase === "roll") return { type: "roll" };
  if (view.phase === "robber") return { type: "move-robber", tileId: chooseRobber(view) };
  if (view.phase === "steal") {
    const [targetSeatId] = [...actions.victims].sort((a, b) => view.seats[b].resourceCount - view.seats[a].resourceCount);
    return { type: "steal", targetSeatId };
  }
  if (view.phase === "free-roads") {
    return actions.roads.length ? { type: "place-road", edgeId: roadChoice(view) } : { type: "skip-free-roads" };
  }
  if (actions.cities.length) return { type: "upgrade-city", vertexId: topVertex(view, actions.cities) };
  if (actions.settlements.length) return { type: "place-settlement", vertexId: topVertex(view, actions.settlements) };
  for (const card of view.you.development) {
    if (!actions.playCardIds.includes(card.id) || denied.has(card.id)) continue;
    if (card.kind === "year-of-plenty") return { type: "play-development", cardId: card.id, resources: ["ore", "ore"] };
    if (card.kind === "monopoly") return { type: "play-development", cardId: card.id, resource: "ore" };
    return { type: "play-development", cardId: card.id };
  }

  const count = Object.values(view.buildings).filter((building) => building.seat === seatId && building.kind === "city").length;
  const swap = count < 4 ? swapForCost(view, COSTS.city, denied) : null;
  if (swap) return swap;
  const nearWin = view.seats[seatId].score + hiddenPoints >= 8;
  if (nearWin && actions.canBuyDevelopment) return { type: "buy-development" };
  if (actions.roads.length && view.seats[seatId].roadLength < 8) return { type: "place-road", edgeId: roadChoice(view) };
  if (actions.canBuyDevelopment) return { type: "buy-development" };
  const buildSwap = swapForCost(view, COSTS.settlement, denied);
  if (buildSwap) return buildSwap;
  return { type: "end-turn" };
}
