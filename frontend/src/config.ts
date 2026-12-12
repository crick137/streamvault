// How the preprod UI finds a chain. The key is whoever runs the app supplies
// it in frontend/.env (see .env.example). Nothing here is a secret in source.

export const NETWORKS = ["preview", "preprod", "mainnet"] as const;
export type NetworkName = (typeof NETWORKS)[number];

export type ProviderSpec =
  | { kind: "blockfrost"; projectId: string }
  | { kind: "demeter"; url: string };

export type FrontendEnv = {
  network?: string;
  blockfrostProjectId?: string;
  demeterApiKey?: string;
};

export type NetworkChoice = {
  name: NetworkName;
  networkId: 0 | 1;
};

const DEMETER_HOST = "blockfrost-m1.demeter.run";

export function resolveNetwork(raw: string | undefined): NetworkChoice | { message: string } {
  const name = (raw ?? "preprod").trim().toLowerCase();
  if (name !== "preview" && name !== "preprod" && name !== "mainnet") {
    return {
      message: `VITE_CARDANO_NETWORK must be preview, preprod or mainnet. Got "${raw ?? ""}".`,
    };
  }
  return { name, networkId: name === "mainnet" ? 1 : 0 };
}

export function isNetworkChoice(value: NetworkChoice | { message: string }): value is NetworkChoice {
  return "name" in value;
}

/** Strip a pasted pair of quotes. Does not log the value. */
function cleanKey(raw: string | undefined): string {
  let value = (raw ?? "").trim();
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    value = value.slice(1, -1).trim();
  }
  return value;
}

/**
 * Blockfrost project id, else a Demeter key turned into that network's
 * Blockfrost-compatible base URL. The id must start with the network name:
 * Mesh uses those seven characters to pick the host.
 */
export function resolveProvider(
  network: NetworkName,
  env: FrontendEnv,
): ProviderSpec | { message: string } {
  const projectId = cleanKey(env.blockfrostProjectId);
  if (projectId) {
    if (!projectId.startsWith(network)) {
      return {
        message:
          `VITE_BLOCKFROST_PROJECT_ID must start with "${network}" so it talks to that network.`,
      };
    }
    return { kind: "blockfrost", projectId };
  }

  const apiKey = cleanKey(env.demeterApiKey);
  if (apiKey) {
    if (apiKey.includes("/") || apiKey.includes(" ")) {
      return { message: "VITE_DEMETER_API_KEY must be the key alone, not a URL." };
    }
    return {
      kind: "demeter",
      url: `https://${apiKey}.cardano-${network}.${DEMETER_HOST}/api/v0`,
    };
  }

  return {
    message:
      "No provider key. Copy frontend/.env.example to frontend/.env and set VITE_BLOCKFROST_PROJECT_ID (a Blockfrost " +
      `${network} project id) or VITE_DEMETER_API_KEY, then restart \`just frontend\`.`,
  };
}

export function isProviderSpec(value: ProviderSpec | { message: string }): value is ProviderSpec {
  return "kind" in value;
}

export function configFromVite(): { network: ReturnType<typeof resolveNetwork>; provider: ProviderSpec | { message: string } } {
  const network = resolveNetwork(import.meta.env.VITE_CARDANO_NETWORK);
  if (!isNetworkChoice(network)) return { network, provider: { message: network.message } };
  return {
    network,
    provider: resolveProvider(network.name, {
      blockfrostProjectId: import.meta.env.VITE_BLOCKFROST_PROJECT_ID,
      demeterApiKey: import.meta.env.VITE_DEMETER_API_KEY,
    }),
  };
}
