import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";
import { getBundledScript, readVestingScript, type Blueprint } from "streamvault-off-chain";

describe("blueprint/plutus.json", () => {
  it("is the ContractsLibrary vesting script the UI will display", () => {
    const path = resolve("..", "blueprint", "plutus.json");
    const blueprint = JSON.parse(readFileSync(path, "utf8")) as Blueprint;
    const fromFile = readVestingScript(blueprint, 0);
    const bundled = getBundledScript(0);
    expect(fromFile.hash).toBe(bundled.hash);
    expect(fromFile.address).toBe(bundled.address);
    expect(fromFile.address.startsWith("addr_test1")).toBe(true);
    expect(fromFile.hash).toMatch(/^[0-9a-f]{56}$/);
  });
});
