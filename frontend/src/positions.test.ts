import { describe, expect, it } from "vitest";
import type { VestingDatum } from "streamvault-off-chain";

import { phaseOf, positionView } from "./positions.js";

const datum: VestingDatum = {
  beneficiary: { kind: "key", hash: "ab".repeat(28) },
  locker: { kind: "key", hash: "cd".repeat(28) },
  vesting: [{ policyId: "", assetName: "", total: 100_000_000n }],
  startTime: 1_000,
  endTime: 11_000,
  recoveryTime: 21_000,
};

describe("positionView", () => {
  it("vests nothing at the start", () => {
    const view = positionView(datum, 100_000_000n, 1_000);
    expect(view.phase).toBe("waiting");
    expect(view.vested).toBe(0n);
    expect(view.claimable).toBe(0n);
  });

  it("vests half the schedule halfway through", () => {
    const view = positionView(datum, 100_000_000n, 6_000);
    expect(view.phase).toBe("vesting");
    expect(view.vested).toBe(50_000_000n);
    expect(view.claimable).toBe(50_000_000n);
    expect(view.percent).toBe(50);
  });

  it("is fully claimable at end_time and not yet cancellable", () => {
    const view = positionView(datum, 100_000_000n, 11_000);
    expect(phaseOf(datum, 11_000)).toBe("vested");
    expect(view.claimable).toBe(100_000_000n);
    expect(phaseOf(datum, 21_000)).toBe("vested");
    expect(phaseOf(datum, 21_001)).toBe("recoverable");
  });

  it("counts lovelace above the scheduled total as claimable", () => {
    const view = positionView(datum, 101_000_000n, 1_000);
    expect(view.vested).toBe(0n);
    expect(view.claimable).toBe(1_000_000n);
  });
});
