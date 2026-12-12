import { describe, expect, it } from "vitest";

import { isNetworkChoice, isProviderSpec, resolveNetwork, resolveProvider } from "./config.js";

describe("resolveNetwork", () => {
  it("defaults to preprod", () => {
    const network = resolveNetwork(undefined);
    expect(isNetworkChoice(network) && network).toEqual({ name: "preprod", networkId: 0 });
  });

  it("accepts mainnet", () => {
    const network = resolveNetwork("mainnet");
    expect(isNetworkChoice(network) && network.networkId).toBe(1);
  });

  it("rejects an unknown name", () => {
    const network = resolveNetwork("devnet");
    expect(isNetworkChoice(network)).toBe(false);
  });
});

describe("resolveProvider", () => {
  it("prefers a Blockfrost project id that names the network", () => {
    const provider = resolveProvider("preprod", {
      blockfrostProjectId: "preprodExampleKey",
      demeterApiKey: "should-not-win",
    });
    expect(provider).toEqual({ kind: "blockfrost", projectId: "preprodExampleKey" });
  });

  it("rejects a project id for a different network", () => {
    const provider = resolveProvider("preprod", { blockfrostProjectId: "previewExampleKey" });
    expect(isProviderSpec(provider)).toBe(false);
  });

  it("builds a Demeter preprod URL without putting the key in the error path", () => {
    const provider = resolveProvider("preprod", { demeterApiKey: "proj-key" });
    expect(provider).toEqual({
      kind: "demeter",
      url: "https://proj-key.cardano-preprod.blockfrost-m1.demeter.run/api/v0",
    });
  });

  it("asks for a key when both are blank", () => {
    const provider = resolveProvider("preprod", {});
    expect(isProviderSpec(provider)).toBe(false);
    if (!isProviderSpec(provider)) {
      expect(provider.message).toContain("VITE_BLOCKFROST_PROJECT_ID");
      expect(provider.message).toContain("VITE_DEMETER_API_KEY");
    }
  });
});
