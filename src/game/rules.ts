import { geometry } from "../shared/maps";
import {
  COSTS, PIECE_LIMITS, RESOURCES, WINNING_SCORE, canPay, countCards, emptyCounts, islandRulesIdForSeats,
} from "../shared/model";
import type {
  AvailableActions, Building, Bundle, Counts, DevelopmentCard, DevelopmentKind, DiscardRequest,
  IslandMap, IslandRulesId, MarketOffer, Phase, PublicEvent, Resource, Roll, SeatCount, SeatId, Theft, TradeOffer, TurnRole, Winner,
} from "../shared/model";
import type { Action, Command, ErrorCode } from "../shared/protocol";
import { islandRulesForSeats } from "./rule-config";
import type { IslandRuleConfig } from "./rule-config";

interface Player {
  id: SeatId;
  name: string;
  hand: Counts;
  development: (DevelopmentCard & { actionTurnId?: number })[];
  knights: number;
  roadLength: number;
  playedDevelopmentTurn: number | null;
}

export interface RuleInput {
  now: number;
  random: { int(maxExclusive: number): number; id(): string };
}

export interface Snapshot {
  practice?: true;
  tradeReply?: { from: SeatId; to: SeatId; phaseId: number; accepted: boolean };
  readonly gameKind: "island";
  readonly schemaVersion: 2;
  readonly rulesId: IslandRulesId;
  readonly rulesVersion: 1;
  readonly seatCount: SeatCount;
  readonly rules: IslandRuleConfig;
  gameId: string;
  version: number;
  readonly map: IslandMap;
  seats: Player[];
  phase: Phase;
  phaseId: number;
  actor: SeatId | null;
  primarySeatId: SeatId | null;
  secondarySeatId: SeatId | null;
  turnRole: TurnRole;
  turn: number;
  setupStep: number | null;
  setupVertex: string | null;
  deadlineAt: number | null;
  pausedRemainingMs: number | null;
  buildings: Record<string, Building>;
  roads: Record<string, SeatId>;
  robberTileId: string;
  bank: Counts;
  deck: DevelopmentKind[];
  deckCursor: number;
  roll: Roll | null;
  discards: Partial<Record<SeatId, DiscardRequest>>;
  offers: TradeOffer[];
  marketOffer?: MarketOffer;
  returnPhase: "roll" | "action" | null;
  freeRoadsRemaining: number;
  awards: { longestRoad: SeatId | null; largestArmy: SeatId | null };
  lastTheft: Theft | null;
  winner: Winner | null;
  event: PublicEvent | null;
}

type LegacySnapshot = Omit<Snapshot,
  "gameKind" | "schemaVersion" | "rulesId" | "seatCount" | "rules" | "map" | "primarySeatId" | "secondarySeatId" | "turnRole"
> & {
  schemaVersion: 1;
  rulesId: "base_4";
  map: Omit<IslandMap, "rulesId">;
};

export function migrateIslandSnapshot(raw: unknown): Snapshot {
  if (!raw || typeof raw !== "object") throw new Error("Unsupported island snapshot");
  const saved = raw as Snapshot | LegacySnapshot;
  if (saved.schemaVersion === 2 && saved.gameKind === "island" && saved.rulesVersion === 1 && saved.rules
    && saved.rulesId && saved.rulesId === saved.map?.rulesId) return saved;
  if (saved.schemaVersion !== 1 || saved.rulesVersion !== 1 || saved.rulesId !== "base_4") {
    throw new Error("Unsupported island snapshot");
  }
  return {
    ...saved,
    gameKind: "island",
    schemaVersion: 2,
    seatCount: 4,
    rules: islandRulesForSeats(4),
    map: { ...saved.map, rulesId: "base_4" },
    primarySeatId: saved.turn > 0 ? saved.actor : null,
    secondarySeatId: null,
    turnRole: "primary",
  };
}

function createPlayer(id: SeatId, name: string): Player {
  return { id, name, hand: emptyCounts(), development: [], knights: 0, roadLength: 0, playedDevelopmentTurn: null };
}

export function createSnapshot(map: IslandMap, hostName: string, input: RuleInput, seatCount: SeatCount = 4): Snapshot {
  const rulesId = islandRulesIdForSeats(seatCount);
  if (!rulesId || map.rulesId !== rulesId) throw new Error("Map does not match the island seat count");
  const rules = islandRulesForSeats(seatCount);
  const bank = emptyCounts();
  for (const resource of RESOURCES) bank[resource] = rules.bankSize;
  return {
    gameKind: "island", schemaVersion: 2, rulesId, rulesVersion: 1, seatCount, rules,
    gameId: input.random.id(), version: 1, map: structuredClone(map),
    seats: [createPlayer(0, hostName)], phase: "lobby", phaseId: 1, actor: null, turn: 0,
    primarySeatId: null, secondarySeatId: null, turnRole: "primary",
    setupStep: null, setupVertex: null, deadlineAt: null, pausedRemainingMs: null,
    buildings: {}, roads: {}, robberTileId: map.robberStartTileId, bank, deck: [], deckCursor: 0,
    roll: null, discards: {}, offers: [], returnPhase: null, freeRoadsRemaining: 0,
    awards: { longestRoad: null, largestArmy: null }, lastTheft: null, winner: null, event: null,
  };
}

export function joinSnapshot(state: Snapshot, name: string): { state: Snapshot; seatId: SeatId } | null {
  if (state.phase !== "lobby" || state.seats.length >= state.seatCount) return null;
  const seatId = state.seats.length as SeatId;
  return { state: { ...state, seats: [...state.seats, createPlayer(seatId, name)], version: state.version + 1,
    event: { kind: "join", seatId } }, seatId };
}

function transition(state: Snapshot, phase: Phase, now: number) {
  if (state.phase === "action") {
    state.offers = [];
    delete state.marketOffer;
  }
  state.phase = phase;
  state.phaseId += 1;
  const { deadlines, partnerActionSeconds } = state.rules;
  const duration = phase === "action" && state.turnRole === "partner"
    ? partnerActionSeconds ?? deadlines.action : deadlines[phase];
  state.deadlineAt = duration === null ? null : now + duration * 1000;
}

function beginPrimaryTurn(state: Snapshot, seat: SeatId, now: number) {
  const { partnerOffset } = state.rules;
  state.primarySeatId = seat;
  state.secondarySeatId = partnerOffset === null ? null : ((seat + partnerOffset) % state.seatCount) as SeatId;
  state.actor = seat;
  state.turnRole = "primary";
  state.turn += 1;
  transition(state, "roll", now);
}

function resumeAfterEffect(state: Snapshot, now: number) {
  const phase = state.returnPhase ?? "action";
  state.returnPhase = null;
  state.freeRoadsRemaining = 0;
  transition(state, phase, now);
}

function shuffledDeck(counts: IslandRuleConfig["developmentCounts"], random: RuleInput["random"]): DevelopmentKind[] {
  const kinds = Object.keys(counts) as DevelopmentKind[];
  const deck = kinds.flatMap((kind) => Array<DevelopmentKind>(counts[kind]).fill(kind));
  for (let i = deck.length - 1; i > 0; i--) {
    const j = random.int(i + 1);
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

function changeHand(hand: Counts, bundle: Bundle, sign: 1 | -1) {
  for (const resource of RESOURCES) hand[resource] += (bundle[resource] ?? 0) * sign;
}
function pay(state: Snapshot, seat: SeatId, bundle: Bundle) {
  changeHand(state.seats[seat].hand, bundle, -1);
  changeHand(state.bank, bundle, 1);
}
function draw(state: Snapshot, seat: SeatId, bundle: Bundle) {
  changeHand(state.bank, bundle, -1);
  changeHand(state.seats[seat].hand, bundle, 1);
}

function distribute(state: Snapshot, requests: Counts[]) {
  const gains = state.seats.map(() => 0);
  const paid = new Set<Resource>();
  for (const resource of RESOURCES) {
    const recipients = state.seats.filter(({ id }) => requests[id][resource] > 0);
    const total = recipients.reduce((sum, { id }) => sum + requests[id][resource], 0);
    if (total > state.bank[resource] && recipients.length !== 1) continue;
    for (const { id } of recipients) {
      const amount = Math.min(requests[id][resource], state.bank[resource]);
      draw(state, id, { [resource]: amount });
      gains[id] += amount;
      if (amount) paid.add(resource);
    }
  }
  return { gains, paid };
}

function produce(state: Snapshot, total: number) {
  const board = geometry(state.map);
  const requests = state.seats.map(() => emptyCounts());
  const producing = (board.producing.get(total) ?? []).filter(tile => tile.id !== state.robberTileId
    && board.tileVertices.get(tile.id)?.some(id => state.buildings[id]));
  for (const tile of producing) {
    if (tile.terrain === "desert") continue;
    for (const vertexId of board.tileVertices.get(tile.id) ?? []) {
      const building = state.buildings[vertexId];
      if (building) requests[building.seat][tile.terrain] += building.kind === "city" ? 2 : 1;
    }
  }
  const { gains, paid } = distribute(state, requests);
  return { gains, tiles: producing.filter(tile => tile.terrain !== "desert" && paid.has(tile.terrain)).map(tile => tile.id) };
}

function grantOpeningResources(state: Snapshot, seat: SeatId, vertexId: string) {
  const board = geometry(state.map);
  const requests = state.seats.map(() => emptyCounts());
  for (const tileId of board.vertices.get(vertexId)!.tiles) {
    const terrain = board.tiles.get(tileId)!.terrain;
    if (terrain !== "desert") requests[seat][terrain] += 1;
  }
  distribute(state, requests);
}

function countBuildings(state: Snapshot, seat: SeatId, kind: Building["kind"]): number {
  return Object.values(state.buildings).filter((building) => building.seat === seat && building.kind === kind).length;
}
function legalSettlements(state: Snapshot, seat: SeatId, opening: boolean): string[] {
  if (countBuildings(state, seat, "settlement") >= PIECE_LIMITS.settlement) return [];
  return [...geometry(state.map).vertices.values()].filter((vertex) =>
    !state.buildings[vertex.id]
    && vertex.neighbors.every((neighbor) => !state.buildings[neighbor])
    && (opening || vertex.edges.some((id) => state.roads[id] === seat)),
  ).map(({ id }) => id);
}
function legalRoads(state: Snapshot, seat: SeatId): string[] {
  if (Object.values(state.roads).filter((owner) => owner === seat).length >= PIECE_LIMITS.road) return [];
  const board = geometry(state.map);
  if (state.phase === "setup-road" && state.setupVertex) {
    return board.vertices.get(state.setupVertex)!.edges.filter((edgeId) => state.roads[edgeId] === undefined);
  }
  return [...board.edges.values()].filter((edge) =>
    state.roads[edge.id] === undefined && edge.vertices.some((vertexId) => {
      const building = state.buildings[vertexId];
      if (building) return building.seat === seat;
      return board.vertices.get(vertexId)!.edges.some((id) => state.roads[id] === seat);
    }),
  ).map(({ id }) => id);
}
function legalCities(state: Snapshot, seat: SeatId): string[] {
  if (countBuildings(state, seat, "city") >= PIECE_LIMITS.city) return [];
  return Object.entries(state.buildings)
    .filter(([, building]) => building.kind === "settlement" && building.seat === seat)
    .map(([id]) => id);
}

export function longestRoad(state: Snapshot, seat: SeatId): number {
  const board = geometry(state.map);
  const visited = new Set<string>();
  function walk(vertexId: string): number {
    const building = state.buildings[vertexId];
    if (visited.size > 0 && building && building.seat !== seat) return visited.size;
    let best = visited.size;
    for (const edgeId of board.vertices.get(vertexId)!.edges) {
      if (state.roads[edgeId] !== seat || visited.has(edgeId)) continue;
      visited.add(edgeId);
      const other = board.edges.get(edgeId)!.vertices.find((id) => id !== vertexId)!;
      best = Math.max(best, walk(other));
      visited.delete(edgeId);
    }
    return best;
  }

  let best = 0;
  for (const [edgeId, owner] of Object.entries(state.roads)) {
    if (owner !== seat) continue;
    for (const vertexId of board.edges.get(edgeId)!.vertices) best = Math.max(best, walk(vertexId));
  }
  return best;
}

function awardHolder(seats: Player[], field: "roadLength" | "knights", minimum: number, previous: SeatId | null): SeatId | null {
  const best = Math.max(...seats.map((seat) => seat[field]));
  if (best < minimum) return null;
  const leaders = seats.filter((seat) => seat[field] === best).map(({ id }) => id);
  if (previous !== null && leaders.includes(previous)) return previous;
  return leaders.length === 1 ? leaders[0] : null;
}

function updateRoadAward(state: Snapshot) {
  for (const seat of state.seats) seat.roadLength = longestRoad(state, seat.id);
  state.awards.longestRoad = awardHolder(state.seats, "roadLength", 5, state.awards.longestRoad);
}

export function publicScore(state: Snapshot, seat: SeatId): number {
  return countBuildings(state, seat, "settlement") + 2 * countBuildings(state, seat, "city")
    + (state.awards.longestRoad === seat ? 2 : 0) + (state.awards.largestArmy === seat ? 2 : 0);
}
export function hiddenScore(state: Snapshot, seat: SeatId): number {
  return state.seats[seat].development.filter((card) => card.kind === "victory-point").length;
}

function checkVictory(state: Snapshot, now: number) {
  if (state.actor === null || state.turn === 0 || state.phase === "finished") return;
  if (state.rules.partnerOffset === null && state.phase !== "action" && state.phase !== "roll") return;
  const score = publicScore(state, state.actor) + hiddenScore(state, state.actor);
  if (score < WINNING_SCORE) return;
  state.winner = { seatId: state.actor, score };
  state.event = { kind: "finish", seatId: state.actor };
  state.returnPhase = null;
  state.freeRoadsRemaining = 0;
  transition(state, "finished", now);
}

function victims(state: Snapshot, seat: SeatId): SeatId[] {
  const board = geometry(state.map);
  const candidates = new Set<SeatId>();
  for (const vertex of board.tileVertices.get(state.robberTileId) ?? []) {
    const building = state.buildings[vertex];
    if (building && building.seat !== seat && countCards(state.seats[building.seat].hand) > 0) {
      candidates.add(building.seat);
    }
  }
  return [...candidates].sort();
}

function bankRates(state: Snapshot, seat: SeatId): Counts {
  const rates: Counts = { wood: 4, brick: 4, wool: 4, grain: 4, ore: 4 };
  for (const port of state.map.ports) {
    if (!port.vertexIds.some((vertex) => state.buildings[vertex]?.seat === seat)) continue;
    for (const resource of RESOURCES) {
      if (port.resource === null || port.resource === resource) rates[resource] = Math.min(rates[resource], port.ratio);
    }
  }
  return rates;
}

function actionTurnId(state: Snapshot): number {
  // Keep the original turn IDs for saved four-seat cards.
  return state.rules.partnerOffset === null ? state.turn : state.turn * 2 - (state.turnRole === "primary" ? 1 : 0);
}

function cardCanPlay(state: Snapshot, seat: SeatId, card: Player["development"][number]): boolean {
  const opportunity = actionTurnId(state);
  if (card.kind === "victory-point" || (card.actionTurnId ?? card.boughtTurn) === opportunity) return false;
  if (state.seats[seat].playedDevelopmentTurn === opportunity) return false;
  return card.kind !== "road-building" || legalRoads(state, seat).length > 0;
}

export function availableActions(state: Snapshot, seat: SeatId): AvailableActions {
  const host = seat === 0;
  const enabled = state.pausedRemainingMs === null;
  const own = enabled && state.actor === seat;
  const action = own && state.phase === "action";
  const hand = state.seats[seat].hand;
  const roll = own && state.phase === "roll";
  const roadWork = own && (state.phase === "setup-road" || state.phase === "free-roads");
  const settlementWork = own && state.phase === "setup-settlement";
  return {
    settlements: settlementWork || (action && canPay(hand, COSTS.settlement))
      ? legalSettlements(state, seat, settlementWork) : [],
    roads: roadWork || (action && canPay(hand, COSTS.road)) ? legalRoads(state, seat) : [],
    cities: action && canPay(hand, COSTS.city) ? legalCities(state, seat) : [],
    robberTiles: own && state.phase === "robber" ? state.map.tiles.filter(({ id }) => id !== state.robberTileId).map(({ id }) => id) : [],
    victims: own && state.phase === "steal" ? victims(state, seat) : [],
    discard: enabled && state.phase === "discard" ? state.discards[seat] ?? null : null,
    canStart: host && state.phase === "lobby" && state.seats.length === state.seatCount,
    canRoll: roll,
    canEnd: action,
    canBuyDevelopment: action && state.deckCursor < state.deck.length && canPay(hand, COSTS.development),
    canTrade: action && state.turnRole === "primary",
    canBankTrade: action,
    canSkipRoads: own && state.phase === "free-roads",
    canPause: host && enabled && state.deadlineAt !== null,
    canResume: host && !enabled,
    bankRates: bankRates(state, seat),
    playCardIds: action || roll
      ? state.seats[seat].development.filter((card) => cardCanPlay(state, seat, card)).map(({ id }) => id) : [],
  };
}

function playDevelopment(state: Snapshot, seat: SeatId, action: Extract<Action, { type: "play-development" }>, input: RuleInput): ErrorCode | null {
  if (state.actor !== seat || (state.phase !== "action" && state.phase !== "roll")) return "card-unavailable";
  const player = state.seats[seat];
  const card = player.development.find(({ id }) => id === action.cardId);
  if (!card || !cardCanPlay(state, seat, card)) return "card-unavailable";
  const { resources, resource } = action;
  if ((resource !== undefined) !== (card.kind === "monopoly") || (resources !== undefined) !== (card.kind === "year-of-plenty")) {
    return "card-unavailable";
  }
  switch (card.kind) {
    case "knight":
      player.knights += 1;
      state.awards.largestArmy = awardHolder(state.seats, "knights", 3, state.awards.largestArmy);
      state.returnPhase = state.phase;
      transition(state, "robber", input.now);
      break;
    case "road-building":
      state.returnPhase = state.phase;
      state.freeRoadsRemaining = 2;
      transition(state, "free-roads", input.now);
      break;
    case "year-of-plenty": {
      const chosen = resources!;
      const available = Math.min(2, countCards(state.bank));
      if (available === 0 || chosen.length !== available) return "bank-unavailable";
      const bundle = emptyCounts();
      for (const item of chosen) bundle[item] += 1;
      if (!canPay(state.bank, bundle)) return "bank-unavailable";
      draw(state, seat, bundle);
      break;
    }
    case "monopoly": {
      const item = resource!;
      for (const other of state.seats) {
        if (other.id === seat) continue;
        player.hand[item] += other.hand[item];
        other.hand[item] = 0;
      }
      break;
    }
  }
  player.development = player.development.filter(({ id }) => id !== card.id);
  player.playedDevelopmentTurn = actionTurnId(state);
  state.event = { kind: "play-development", seatId: seat };
  return null;
}

function proposeTrade(state: Snapshot, seat: SeatId, action: Extract<Action, { type: "offer-trade" }>, random: RuleInput["random"]): ErrorCode | null {
  const { targetSeatId, give, want, replace } = action;
  if (targetSeatId !== undefined && (targetSeatId === seat || !state.seats[targetSeatId])) return "trade-unavailable";
  if (countCards(give) === 0 || countCards(want) === 0
    || RESOURCES.some((resource) => (give[resource] ?? 0) > 0 && (want[resource] ?? 0) > 0)
    || !canPay(state.seats[seat].hand, give)) return "trade-unavailable";
  const current = targetSeatId === undefined
    ? state.marketOffer : state.offers.find((offer) => offer.from === seat && offer.to === targetSeatId);
  if (replace && (!current || current.id !== replace.offerId || current.revision !== replace.revision)) return "trade-unavailable";
  if (current && !replace) return "trade-unavailable";
  const terms = {
    id: current?.id ?? random.id(), revision: current ? current.revision + 1 : 1,
    from: seat, phaseId: state.phaseId, give, want,
  };
  delete state.tradeReply;
  if (targetSeatId === undefined) {
    // Switching to the market replaces any private quotes left by an older browser.
    state.offers = [];
    state.marketOffer = { ...terms, responses: {} };
  } else {
    if (state.marketOffer) return "trade-unavailable";
    state.offers = [...state.offers.filter(({ id }) => id !== terms.id), { ...terms, to: targetSeatId }];
  }
  return null;
}

function settleTrade(state: Snapshot, offer: TradeOffer | MarketOffer, partnerSeatId: SeatId): ErrorCode | null {
  const from = state.seats[offer.from].hand;
  const to = state.seats[partnerSeatId].hand;
  if (!canPay(from, offer.give) || !canPay(to, offer.want)) return "trade-unavailable";
  changeHand(from, offer.give, -1);
  changeHand(to, offer.give, 1);
  changeHand(to, offer.want, -1);
  changeHand(from, offer.want, 1);
  state.event = { kind: "trade", seatId: offer.from, targetSeatId: partnerSeatId };
  return null;
}

function matchesOffer(offer: MarketOffer | TradeOffer, key: { offerId: string; revision: number }, state: Snapshot) {
  return offer.id === key.offerId && offer.revision === key.revision && offer.phaseId === state.phaseId && offer.from === state.actor;
}

function respondTrade(state: Snapshot, seat: SeatId, action: Extract<Action, { type: "respond-trade" }>): ErrorCode | null {
  const market = state.marketOffer;
  if (market && matchesOffer(market, action, state)) {
    if (action.response === "cancel") {
      if (seat !== market.from) return "trade-unavailable";
      delete state.marketOffer;
    } else if (action.response === "pending") {
      if (seat === market.from || !market.responses[seat]) return "trade-unavailable";
      delete market.responses[seat];
    } else {
      if (seat === market.from || market.responses[seat] === action.response) return "trade-unavailable";
      if (action.response === "accept" && !canPay(state.seats[seat].hand, market.want)) return "trade-unavailable";
      market.responses[seat] = action.response;
    }
    return null;
  }
  const offer = state.offers.find(offer => matchesOffer(offer, action, state));
  if (!offer || action.response === "pending" || (action.response === "cancel" ? offer.from !== seat : offer.to !== seat)) return "trade-unavailable";
  if (action.response === "accept") {
    const error = settleTrade(state, offer, offer.to);
    if (error) return error;
  }
  if (state.practice && action.response !== "cancel") {
    state.tradeReply = { from: offer.from, to: seat, phaseId: state.phaseId, accepted: action.response === "accept" };
  }
  state.offers = state.offers.filter(({ id }) => id !== offer.id);
  return null;
}

function apply(state: Snapshot, seat: SeatId, action: Action, input: RuleInput): ErrorCode | null {
  const { now, random } = input;
  const player = state.seats[seat];
  const own = state.actor === seat;
  const active = own && state.phase === "action";
  if (state.pausedRemainingMs !== null && action.type !== "resume") return "not-allowed";
  switch (action.type) {
    case "start":
      if (seat !== 0 || state.phase !== "lobby") return "not-allowed";
      if (state.seats.length !== state.seatCount) return "not-ready";
      state.deck = shuffledDeck(state.rules.developmentCounts, random);
      state.actor = 0;
      state.setupStep = 0;
      transition(state, "setup-settlement", now);
      state.event = { kind: "start", seatId: seat };
      break;
    case "pause":
      if (seat !== 0 || state.deadlineAt === null) return "not-allowed";
      state.pausedRemainingMs = Math.max(0, state.deadlineAt - now);
      state.deadlineAt = null;
      state.event = { kind: "pause", seatId: seat };
      break;
    case "resume":
      if (seat !== 0 || state.pausedRemainingMs === null) return "not-allowed";
      state.deadlineAt = now + state.pausedRemainingMs;
      state.pausedRemainingMs = null;
      state.event = { kind: "resume", seatId: seat };
      break;
    case "place-settlement": {
      const opening = own && state.phase === "setup-settlement";
      if (!opening && !active) return "not-allowed";
      if (!legalSettlements(state, seat, opening).includes(action.vertexId)) return "invalid-location";
      if (!opening && !canPay(player.hand, COSTS.settlement)) return "insufficient-resources";
      state.buildings[action.vertexId] = { seat, kind: "settlement" };
      if (opening) {
        state.setupVertex = action.vertexId;
        if (state.setupStep! >= state.seatCount) grantOpeningResources(state, seat, action.vertexId);
        transition(state, "setup-road", now);
      } else {
        pay(state, seat, COSTS.settlement);
        updateRoadAward(state);
      }
      state.event = { kind: "settlement", seatId: seat, pieceId: action.vertexId };
      break;
    }
    case "place-road": {
      const opening = own && state.phase === "setup-road";
      const free = own && state.phase === "free-roads";
      if (!opening && !free && !active) return "not-allowed";
      if (!legalRoads(state, seat).includes(action.edgeId)) return "invalid-location";
      if (!opening && !free) {
        if (!canPay(player.hand, COSTS.road)) return "insufficient-resources";
        pay(state, seat, COSTS.road);
      }
      state.roads[action.edgeId] = seat;
      updateRoadAward(state);
      if (opening) {
        state.setupVertex = null;
        const next = state.setupStep! + 1;
        if (next < state.seatCount * 2) {
          state.setupStep = next;
          state.actor = Math.min(next, state.seatCount * 2 - 1 - next) as SeatId;
          transition(state, "setup-settlement", now);
        } else {
          state.setupStep = null;
          beginPrimaryTurn(state, 0, now);
        }
      }
      if (free) {
        state.freeRoadsRemaining -= 1;
        if (state.freeRoadsRemaining === 0 || legalRoads(state, seat).length === 0) resumeAfterEffect(state, now);
      }
      state.event = { kind: "road", seatId: seat, pieceId: action.edgeId };
      break;
    }
    case "upgrade-city":
      if (!active) return "not-allowed";
      if (!legalCities(state, seat).includes(action.vertexId)) return "invalid-location";
      if (!canPay(player.hand, COSTS.city)) return "insufficient-resources";
      pay(state, seat, COSTS.city);
      state.buildings[action.vertexId] = { seat, kind: "city" };
      state.event = { kind: "city", seatId: seat, pieceId: action.vertexId };
      break;
    case "roll": {
      if (!own || state.phase !== "roll") return "not-allowed";
      const dice: [number, number] = [random.int(6) + 1, random.int(6) + 1];
      state.roll = { id: random.id(), dice, seatId: seat, turn: state.turn };
      const total = dice[0] + dice[1];
      if (total === 7) {
        state.returnPhase = "action";
        for (const other of state.seats) {
          const held = countCards(other.hand);
          if (held > 7) state.discards[other.id] = { id: random.id(), count: Math.floor(held / 2) };
        }
        transition(state, Object.keys(state.discards).length ? "discard" : "robber", now);
      } else {
        state.roll.production = produce(state, total);
        transition(state, "action", now);
      }
      state.event = { kind: "roll", seatId: seat };
      break;
    }
    case "discard": {
      const request = state.discards[seat];
      if (state.phase !== "discard" || request?.id !== action.requestId) return "invalid-discard";
      if (countCards(action.cards) !== request.count || !canPay(player.hand, action.cards)) return "invalid-discard";
      pay(state, seat, action.cards);
      delete state.discards[seat];
      if (!Object.keys(state.discards).length) transition(state, "robber", now);
      state.event = { kind: "discard", seatId: seat };
      break;
    }
    case "move-robber":
      if (!own || state.phase !== "robber") return "not-allowed";
      if (action.tileId === state.robberTileId || !geometry(state.map).tiles.has(action.tileId)) return "invalid-location";
      state.robberTileId = action.tileId;
      if (victims(state, seat).length) transition(state, "steal", now);
      else resumeAfterEffect(state, now);
      state.event = { kind: "robber", seatId: seat };
      break;
    case "steal": {
      if (!own || state.phase !== "steal") return "not-allowed";
      const target = action.targetSeatId;
      if (!victims(state, seat).includes(target)) return "not-allowed";
      const hand = state.seats[target].hand;
      let index = random.int(countCards(hand));
      for (const resource of RESOURCES) {
        if (index < hand[resource]) {
          hand[resource] -= 1;
          player.hand[resource] += 1;
          state.lastTheft = { id: random.id(), from: target, to: seat, resource };
          break;
        }
        index -= hand[resource];
      }
      resumeAfterEffect(state, now);
      state.event = { kind: "steal", seatId: seat, targetSeatId: target };
      break;
    }
    case "buy-development":
      if (!active || state.deckCursor >= state.deck.length) return "card-unavailable";
      if (!canPay(player.hand, COSTS.development)) return "insufficient-resources";
      pay(state, seat, COSTS.development);
      player.development.push({
        id: random.id(), kind: state.deck[state.deckCursor], boughtTurn: state.turn, actionTurnId: actionTurnId(state),
      });
      state.deckCursor += 1;
      state.event = { kind: "buy-development", seatId: seat };
      break;
    case "play-development":
      return playDevelopment(state, seat, action, input);
    case "skip-free-roads":
      if (!own || state.phase !== "free-roads") return "not-allowed";
      resumeAfterEffect(state, now);
      break;
    case "bank-trade": {
      if (!active) return "not-allowed";
      const { give, want } = action;
      const rate = bankRates(state, seat)[give];
      if (give === want || state.bank[want] === 0) return "bank-unavailable";
      if (player.hand[give] < rate) return "insufficient-resources";
      pay(state, seat, { [give]: rate });
      draw(state, seat, { [want]: 1 });
      state.event = { kind: "bank-trade", seatId: seat };
      break;
    }
    case "offer-trade":
      return active && state.turnRole === "primary" ? proposeTrade(state, seat, action, random) : "trade-unavailable";
    case "respond-trade":
      return state.phase === "action" && state.turnRole === "primary" ? respondTrade(state, seat, action) : "trade-unavailable";
    case "confirm-trade": {
      const offer = state.marketOffer;
      if (!active || state.turnRole !== "primary" || !offer || !matchesOffer(offer, action, state)
        || offer.responses[action.partnerSeatId] !== "accept") return "trade-unavailable";
      const error = settleTrade(state, offer, action.partnerSeatId);
      if (error) return error;
      delete state.marketOffer;
      break;
    }
    case "end-turn":
      if (!active) return "not-allowed";
      if (state.turnRole === "primary" && state.secondarySeatId !== null) {
        state.turnRole = "partner";
        state.actor = state.secondarySeatId;
        transition(state, "action", now);
      } else {
        const next = ((state.primarySeatId! + 1) % state.seatCount) as SeatId;
        beginPrimaryTurn(state, next, now);
      }
      state.event = { kind: "end-turn", seatId: seat };
      break;
  }
  return null;
}

export function applyCommand(
  state: Snapshot, seatId: SeatId, command: Command, input: RuleInput,
): { ok: true; state: Snapshot } | { ok: false; error: ErrorCode } {
  if (command.gameId !== state.gameId) return { ok: false, error: "wrong-game" };
  if (command.phaseId !== state.phaseId) return { ok: false, error: "stale-phase" };
  if (!state.seats[seatId] || state.phase === "finished") return { ok: false, error: "not-allowed" };
  const next = structuredClone(state);
  const error = apply(next, seatId, command.action, input);
  if (error) return { ok: false, error };
  checkVictory(next, input.now);
  next.version += 1;
  return { ok: true, state: next };
}
