import { describe, expect, it } from "vitest";

import { posixMs } from "./chain.js";

describe("posixMs", () => {
  it("treats Blockfrost seconds as milliseconds", () => {
    expect(posixMs(1_700_000_000)).toBe(1_700_000_000_000);
  });

  it("leaves an already-millisecond timestamp alone", () => {
    expect(posixMs(1_700_000_000_000)).toBe(1_700_000_000_000);
  });

  it("rejects a missing time", () => {
    expect(posixMs(undefined)).toBeUndefined();
  });
});
