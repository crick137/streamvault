import { describe, expect, it } from "vitest";
import type { PartEntry, UTxO } from "@meshsdk/core";
import {
  vestingScriptAddress,
  type VestingDatum,
} from "@contracts-library/meshjs";

import {
  adaTotal,
  cancelTransactionParts,
  claimableLovelace,
  claimTransactionParts,
  getBundledScript,
  hasBundledBlueprint,
  lockTransactionParts,
  vestingDatumCbor,
  vestingDatumFromCbor,
  vestedQuantity,
} from "./contract.js";

// Builders delegate to @contracts-library/meshjs. These tests check that
// delegation: the schedule is rejected when it is malformed, a partial claim
// keeps a continuation, a full claim does not, and a cancel before recovery
// is refused. No wallet and no network.

const beneficiary = { kind: "key" as const, hash: "11".repeat(28) };
const locker = { kind: "key" as const, hash: "44".repeat(28) };

function datum(overrides: Partial<VestingDatum> = {}): VestingDatum {
  return {
    beneficiary,
    locker,
    vesting: [{ policyId: "", assetName: "", total: 100_000_000n }],
    startTime: 1_000,
    endTime: 2_000,
    recoveryTime: 3_000,
    ...overrides,
  };
}

function flatten(parts: readonly PartEntry[]): Exclude<PartEntry, false | null | undefined | readonly PartEntry[]>[] {
  const flat = [];
  for (const part of parts) {
    if (part == null || part === false) continue;
    if (Array.isArray(part)) flat.push(...flatten(part));
    else flat.push(part);
  }
  return flat;
}

function outputLovelace(part: { output?: { amount?: unknown } }): bigint {
  const amount = part.output?.amount;
  if (Array.isArray(amount)) {
    const coin = amount.find((asset) => asset.unit === "lovelace");
    return BigInt(coin?.quantity ?? 0);
  }
  if (amount !== null && typeof amount === "object" && "coin" in amount) {
    const coin = (amount as { coin?: string }).coin;
    return BigInt(coin ?? 0);
  }
  return 0n;
}

const fakeUtxo = {
  input: {
    txHash: "00".repeat(32),
    outputIndex: 0,
  },
  output: {
    address: vestingScriptAddress(0),
    amount: [{ unit: "lovelace", quantity: "100000000" }],
    plutusData: "d87980",
  },
} as UTxO;

describe("vesting transaction parts", () => {
  it("rejects a schedule that is not strictly increasing", () => {
    expect(() =>
      lockTransactionParts({
        datum: datum({ startTime: 2_000, endTime: 2_000, recoveryTime: 3_000 }),
      }),
    ).toThrow(/startTime/);
    expect(() =>
      lockTransactionParts({
        datum: datum({ endTime: 3_000, recoveryTime: 3_000 }),
      }),
    ).toThrow(/recoveryTime|schedule/i);
  });

  it("locks the scheduled ada at the library script address", () => {
    const parts = flatten(lockTransactionParts({ datum: datum(), networkId: 0 }));
    const outputs = parts.filter((part) => part.kind === "output");
    expect(outputs).toHaveLength(1);
    const output = outputs[0] as { output?: { address?: string } };
    expect(output.output?.address).toBe(vestingScriptAddress(0));
    expect(outputLovelace(output)).toBe(100_000_000n);
  });

  it("keeps a continuation on a partial claim and drops it when fully vested", () => {
    const partial = flatten(
      claimTransactionParts({
        vestingUtxo: fakeUtxo,
        datum: datum(),
        validFrom: 1_500,
      }),
    );
    expect(partial.some((part) => part.kind === "spend")).toBe(true);
    expect(partial.some((part) => part.kind === "validity" && part.from === 1_500)).toBe(true);
    const continuations = partial.filter((part) => part.kind === "output");
    expect(continuations).toHaveLength(1);
    // floor(100_000_000 * 500 / 1000) = 50_000_000 vested, so 50_000_000 stays.
    expect(outputLovelace(continuations[0] as { output?: { amount?: unknown } })).toBe(50_000_000n);

    const full = flatten(
      claimTransactionParts({
        vestingUtxo: fakeUtxo,
        datum: datum(),
        validFrom: 2_000,
      }),
    );
    expect(full.some((part) => part.kind === "spend")).toBe(true);
    expect(full.some((part) => part.kind === "output")).toBe(false);
  });

  it("refuses to cancel before recovery and allows it after", () => {
    expect(() =>
      cancelTransactionParts({
        vestingUtxo: fakeUtxo,
        datum: datum(),
        validFrom: datum().recoveryTime - 1,
      }),
    ).toThrow(/recoveryTime/);

    const parts = flatten(
      cancelTransactionParts({
        vestingUtxo: fakeUtxo,
        datum: datum(),
        validFrom: datum().recoveryTime + 1,
      }),
    );
    expect(parts.some((part) => part.kind === "spend")).toBe(true);
    expect(parts.some((part) => part.kind === "output")).toBe(false);
    expect(parts.some((part) => part.kind === "validity" && part.from === 3_001)).toBe(true);
  });
});

describe("vesting datum and schedule display", () => {
  it("round-trips a datum through the library encoder", () => {
    const original = datum();
    const decoded = vestingDatumFromCbor(vestingDatumCbor(original));
    expect(decoded.beneficiary).toEqual(original.beneficiary);
    expect(decoded.locker).toEqual(original.locker);
    expect(decoded.vesting).toEqual(original.vesting);
    expect(decoded.startTime).toBe(original.startTime);
    expect(decoded.endTime).toBe(original.endTime);
    expect(decoded.recoveryTime).toBe(original.recoveryTime);
  });

  it("reports nothing vested before the start and the whole bundle at the end", () => {
    const schedule = datum();
    expect(vestedQuantity(adaTotal(schedule), schedule.startTime, schedule.endTime, 999)).toBe(0n);
    expect(vestedQuantity(adaTotal(schedule), schedule.startTime, schedule.endTime, 1_000)).toBe(0n);
    expect(vestedQuantity(adaTotal(schedule), schedule.startTime, schedule.endTime, 1_500)).toBe(
      50_000_000n,
    );
    expect(vestedQuantity(10n, 0, 3, 1)).toBe(3n);
    expect(vestedQuantity(adaTotal(schedule), schedule.startTime, schedule.endTime, 2_000)).toBe(
      100_000_000n,
    );
  });

  it("computes claimable lovelace from what is still locked", () => {
    const schedule = datum();
    expect(claimableLovelace(schedule, 100_000_000n, 999)).toBe(0n);
    expect(claimableLovelace(schedule, 100_000_000n, 1_500)).toBe(50_000_000n);
    // After a half claim the UTxO holds the unvested half; nothing more is due yet.
    expect(claimableLovelace(schedule, 50_000_000n, 1_500)).toBe(0n);
    expect(claimableLovelace(schedule, 50_000_000n, 2_000)).toBe(50_000_000n);
  });
});

describe("bundled blueprint", () => {
  const bundled = hasBundledBlueprint();

  it.runIf(bundled)("matches the ContractsLibrary vesting script", () => {
    const script = getBundledScript(0);
    expect(script.hash).toMatch(/^[0-9a-f]{56}$/);
    expect(script.address).toBe(vestingScriptAddress(0));
    expect(script.address.startsWith("addr_test")).toBe(true);
  });
});
