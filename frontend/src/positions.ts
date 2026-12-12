import {
  adaTotal,
  claimableLovelace,
  type VestingDatum,
  vestedQuantity,
} from "streamvault-off-chain";

// What the dashboard shows for one lock. Quantities come from ContractsLibrary
// (`vestedQuantity`, and `claimableLovelace` which subtracts that from the UTxO).

export type Phase = "waiting" | "vesting" | "vested" | "recoverable";

export function phaseOf(datum: VestingDatum, nowMs: number): Phase {
  if (nowMs <= datum.startTime) return "waiting";
  if (nowMs < datum.endTime) return "vesting";
  if (nowMs <= datum.recoveryTime) return "vested";
  return "recoverable";
}

export const PHASE_LABEL: Record<Phase, string> = {
  waiting: "Not started",
  vesting: "Vesting",
  vested: "Fully vested",
  recoverable: "Locker can cancel",
};

export type PositionView = {
  total: bigint;
  vested: bigint;
  claimable: bigint;
  phase: Phase;
  /** 0–100, from the scheduled ada total. */
  percent: number;
};

export function positionView(datum: VestingDatum, lockedLovelace: bigint, nowMs: number): PositionView {
  const total = adaTotal(datum);
  const vested = total === 0n ? 0n : vestedQuantity(total, datum.startTime, datum.endTime, nowMs);
  const claimable = claimableLovelace(datum, lockedLovelace, nowMs);
  const percent = total <= 0n ? 0 : Number((vested * 10_000n) / total) / 100;
  return { total, vested, claimable, phase: phaseOf(datum, nowMs), percent: Math.min(100, percent) };
}
