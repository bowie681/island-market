import { z } from "zod";
import type { GamePlugin, Resolution, RuleInput } from "../platform/contracts";
import type { SeatCount, SeatId } from "../shared/model";
import { NUMBER_COVE_MAX, NUMBER_COVE_MIN, NUMBER_COVE_ROUNDS } from "../shared/numberCove";
import type { NumberCoveRound, NumberCoveView } from "../shared/numberCove";
import { numberPickSchema, seatCountSchema, seatIdSchema } from "../shared/protocol";
import type { PlatformCommand } from "../shared/protocol";

const ROUND_MS = 60_000;
const version = z.number().int().positive();
const seat = z.strictObject({ id: seatIdSchema, name: z.string() });
const pick = z.strictObject({ seatId: seatIdSchema, value: numberPickSchema });
const roundResult = z.strictObject({
  round: version.max(NUMBER_COVE_ROUNDS),
  average: z.number().min(NUMBER_COVE_MIN).max(NUMBER_COVE_MAX),
  picks: z.array(pick).min(4).max(8),
  closestSeatIds: z.array(seatIdSchema).min(1).max(8),
});
const snapshotSchema = z.strictObject({
  gameKind: z.literal("number-cove"),
  rulesId: z.literal("number-cove"),
  rulesVersion: z.literal(1),
  schemaVersion: z.literal(1),
  gameId: z.string().min(1),
  version,
  phaseId: version,
  phase: z.enum(["lobby", "collecting", "finished"]),
  seatCount: seatCountSchema,
  seats: z.array(seat).min(1).max(8),
  submissions: z.array(pick).max(8),
  rounds: z.array(roundResult).max(NUMBER_COVE_ROUNDS),
  deadlineAt: z.number().int().nonnegative().nullable(),
  pausedRemainingMs: z.number().int().nonnegative().nullable(),
});
export type NumberCoveSnapshot = z.infer<typeof snapshotSchema>;

function currentRound(state: NumberCoveSnapshot) {
  if (state.phase === "lobby") return 0;
  return state.phase === "finished" ? NUMBER_COVE_ROUNDS : state.rounds.length + 1;
}

function create(seatCount: SeatCount, name: string, input: RuleInput): NumberCoveSnapshot {
  return {
    gameKind: "number-cove", schemaVersion: 1, rulesId: "number-cove", rulesVersion: 1,
    gameId: input.random.id(), version: 1, phaseId: 1, phase: "lobby", seatCount,
    seats: [{ id: 0, name }], submissions: [], rounds: [], deadlineAt: null, pausedRemainingMs: null,
  };
}

function join(state: NumberCoveSnapshot, name: string) {
  if (state.phase !== "lobby" || state.seats.length >= state.seatCount) return null;
  const seatId = state.seats.length as SeatId;
  return { state: { ...state, seats: [...state.seats, { id: seatId, name }], version: state.version + 1 }, seatId };
}

function reveal(state: NumberCoveSnapshot): NumberCoveRound {
  const picks = [...state.submissions].sort((a, b) => a.seatId - b.seatId);
  const total = picks.reduce((sum, pick) => sum + pick.value, 0);
  // Multiplying by table size before the comparison keeps ties exact.
  const distances = picks.map(({ value }) => Math.abs(value * picks.length - total));
  const closest = Math.min(...distances);
  return {
    round: currentRound(state),
    average: total / picks.length,
    picks,
    closestSeatIds: picks.filter((_, index) => distances[index] === closest).map(({ seatId }) => seatId),
  };
}

function apply(
  state: NumberCoveSnapshot, seatId: SeatId, command: PlatformCommand, { now }: RuleInput,
): Resolution<NumberCoveSnapshot> {
  if (command.gameId !== state.gameId) return { ok: false, error: "wrong-game" };
  if (command.phaseId !== state.phaseId) return { ok: false, error: "stale-phase" };
  if (!state.seats[seatId]) return { ok: false, error: "not-allowed" };

  const next = { ...state, version: state.version + 1 };
  const action = command.action;
  switch (action.type) {
    case "start":
      if (seatId !== 0 || state.phase !== "lobby") return { ok: false, error: "not-allowed" };
      if (state.seats.length !== state.seatCount) return { ok: false, error: "not-ready" };
      next.phase = "collecting";
      next.phaseId += 1;
      next.deadlineAt = now + ROUND_MS;
      break;
    case "pause":
      if (seatId !== 0 || state.deadlineAt === null) return { ok: false, error: "not-allowed" };
      next.pausedRemainingMs = Math.max(0, state.deadlineAt - now);
      next.deadlineAt = null;
      break;
    case "resume":
      if (seatId !== 0 || state.pausedRemainingMs === null) return { ok: false, error: "not-allowed" };
      next.deadlineAt = now + state.pausedRemainingMs;
      next.pausedRemainingMs = null;
      break;
    case "submit-number": {
      if (state.phase !== "collecting" || state.pausedRemainingMs !== null ||
          !numberPickSchema.safeParse(action.value).success) return { ok: false, error: "not-allowed" };
      if (state.submissions.some((submission) => submission.seatId === seatId)) {
        return { ok: false, error: "already-submitted" };
      }
      next.submissions = [...state.submissions, { seatId, value: action.value }];
      if (next.submissions.length === state.seatCount) {
        next.rounds = [...state.rounds, reveal(next)];
        next.submissions = [];
        next.phaseId += 1;
        if (next.rounds.length === NUMBER_COVE_ROUNDS) {
          next.phase = "finished";
          next.deadlineAt = null;
        } else {
          next.deadlineAt = now + ROUND_MS;
        }
      }
      break;
    }
    default:
      return { ok: false, error: "not-allowed" };
  }
  return { ok: true, state: next };
}

function project(state: NumberCoveSnapshot, seatId: SeatId | null, now: number): NumberCoveView {
  const seats = state.seats.map(({ id, name }) => ({
    id, name,
    submitted: state.submissions.some((submission) => submission.seatId === id),
    score: state.rounds.filter(({ closestSeatIds }) => closestSeatIds.includes(id)).length,
  }));
  const highScore = Math.max(...seats.map(({ score }) => score));
  const publicView = {
    protocolVersion: 1,
    gameKind: "number-cove",
    gameId: state.gameId,
    version: state.version,
    phaseId: state.phaseId,
    phase: state.phase,
    seatCount: state.seatCount,
    round: currentRound(state),
    deadlineAt: state.deadlineAt,
    pausedRemainingMs: state.pausedRemainingMs,
    serverNow: now,
    seats,
    rounds: state.rounds.map((round) => ({
      round: round.round,
      average: round.average,
      picks: round.picks.map(({ seatId, value }) => ({ seatId, value })),
      closestSeatIds: [...round.closestSeatIds],
    })),
    winnerSeatIds: state.phase === "finished" ? seats.filter(({ score }) => score === highScore).map(({ id }) => id) : [],
  } as const;
  if (seatId === null || !state.seats[seatId]) return { ...publicView, viewer: "public" };

  const submittedNumber = state.submissions.find((submission) => submission.seatId === seatId)?.value ?? null;
  const host = seatId === 0;
  return {
    ...publicView,
    viewer: "player",
    you: {
      seatId, host, submittedNumber,
      actions: {
        canStart: host && state.phase === "lobby" && state.seats.length === state.seatCount,
        canSubmit: state.phase === "collecting" && state.pausedRemainingMs === null && submittedNumber === null,
        canPause: host && state.deadlineAt !== null,
        canResume: host && state.pausedRemainingMs !== null,
      },
    },
  };
}

export const numberCovePlugin: GamePlugin<NumberCoveSnapshot, SeatCount> = {
  config: (setup) => setup.gameKind === "number-cove" ? setup.seatCount : null,
  initialize: create,
  join,
  apply,
  project,
  migrate: (raw) => snapshotSchema.parse(raw),
};
