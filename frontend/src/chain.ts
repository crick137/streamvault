import { BlockfrostProvider, type IFetcher } from "@meshsdk/core";
import {
  lovelaceOf,
  type VestingPosition,
  vestingDatumFromCbor,
} from "streamvault-off-chain";

import { type ProviderSpec } from "./config.js";

// Listing does not need a wallet. The same datum decoder as the CLI, which is
// the inverse of the ContractsLibrary encoder.

export function createProvider(spec: ProviderSpec): BlockfrostProvider {
  if (spec.kind === "demeter") return new BlockfrostProvider(spec.url);
  return new BlockfrostProvider(spec.projectId);
}

/** Blockfrost `time` is POSIX seconds; some indexers already return milliseconds. */
export function posixMs(time: unknown): number | undefined {
  const value = Number(time);
  if (!Number.isFinite(value)) return undefined;
  return value > 10_000_000_000 ? value : value * 1000;
}

export async function chainNowMs(provider: { get(path: string): Promise<unknown> }): Promise<number> {
  const block = (await provider.get("blocks/latest")) as { time?: unknown } | undefined;
  const timeMs = posixMs(block?.time);
  if (timeMs === undefined) throw new Error("The indexer returned no latest block time.");
  return timeMs;
}

export async function listPositions(provider: IFetcher, scriptAddress: string): Promise<VestingPosition[]> {
  const utxos = await provider.fetchAddressUTxOs(scriptAddress);
  const positions: VestingPosition[] = [];
  for (const utxo of utxos) {
    const cbor = utxo.output.plutusData;
    if (cbor === undefined) continue;
    try {
      positions.push({
        utxo,
        datum: vestingDatumFromCbor(cbor),
        lovelace: lovelaceOf(utxo),
      });
    } catch {
      // A foreign output at this address is not a StreamVault lock.
    }
  }
  positions.sort((a, b) => {
    if (a.datum.startTime !== b.datum.startTime) return a.datum.startTime - b.datum.startTime;
    return a.utxo.input.txHash.localeCompare(b.utxo.input.txHash);
  });
  return positions;
}
