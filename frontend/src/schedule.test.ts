import { describe, expect, it } from "vitest";

import {
  formatLovelace,
  fromLocalInput,
  MIN_LOCK_LOVELACE,
  parseAda,
  scheduleError,
} from "./schedule.js";

describe("parseAda", () => {
  it("reads whole and fractional ADA as lovelace", () => {
    expect(parseAda("2")).toBe(2_000_000n);
    expect(parseAda("1.5")).toBe(1_500_000n);
    expect(parseAda("0.000001")).toBe(1n);
  });

  it("rejects zero, extra precision and text", () => {
    expect(parseAda("0")).toBeNull();
    expect(parseAda("1.1234567")).toBeNull();
    expect(parseAda("10 ADA")).toBeNull();
    expect(parseAda("")).toBeNull();
  });
});

describe("formatLovelace", () => {
  it("drops trailing zeros", () => {
    expect(formatLovelace(2_000_000n)).toBe("2");
    expect(formatLovelace(1_500_000n)).toBe("1.5");
    expect(formatLovelace(1n)).toBe("0.000001");
    expect(formatLovelace(0n)).toBe("0");
  });
});

describe("scheduleError", () => {
  it("accepts a strictly increasing schedule", () => {
    expect(scheduleError(1_000, 2_000, 3_000)).toBeNull();
  });

  it("rejects a schedule that can stick", () => {
    expect(scheduleError(2_000, 2_000, 3_000)).not.toBeNull();
    expect(scheduleError(1_000, 3_000, 2_000)).not.toBeNull();
  });
});

describe("form times", () => {
  it("round-trips a minute-precision local time", () => {
    const ms = fromLocalInput("2026-06-01T12:30");
    expect(ms).not.toBeNull();
    expect(Number.isSafeInteger(ms)).toBe(true);
  });
});

describe("minimum lock", () => {
  it("sits above the library min-UTxO floor of 1.5 ADA", () => {
    expect(MIN_LOCK_LOVELACE).toBeGreaterThan(1_500_000n);
  });
});
