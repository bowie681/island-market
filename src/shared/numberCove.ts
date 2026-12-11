import type { SeatCount, SeatId } from "./model";

export const NUMBER_COVE_MIN = 0;
export const NUMBER_COVE_MAX = 10;
export const NUMBER_COVE_ROUNDS = 3;

export interface NumberPick {
  seatId: SeatId;
  value: number;
}

export interface NumberCoveRound {
  round: number;
  average: number;
  picks: NumberPick[];
  closestSeatIds: SeatId[];
}

interface NumberCoveState {
  protocolVersion: 1;
  gameKind: "number-cove";
  gameId: string;
  version: number;
  phaseId: number;
  phase: "lobby" | "collecting" | "finished";
  seatCount: SeatCount;
  round: number;
  deadlineAt: number | null;
  pausedRemainingMs: number | null;
  serverNow: number;
  seats: { id: SeatId; name: string; score: number; submitted: boolean }[];
  rounds: NumberCoveRound[];
  winnerSeatIds: SeatId[];
}

export type NumberCoveView = NumberCoveState & (
  | { viewer: "public" }
  | {
    viewer: "player";
    you: {
      seatId: SeatId;
      host: boolean;
      submittedNumber: number | null;
      actions: { canStart: boolean; canSubmit: boolean; canPause: boolean; canResume: boolean };
    };
  }
);
