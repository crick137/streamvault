import {
  applyCborEncoding,
  type Asset,
  BuiltTx,
  deserializeAddress,
  deserializeDatum,
  IFetcher,
  ISubmitter,
  NetworkInput,
  type PartEntry,
  resolveScriptHash,
  serializeData,
  serializePlutusScript,
  TxBuilder,
  TxWallet,
  UTxO,
} from "@meshsdk/core";
import {
  cancelParts,
  claimParts,
  type Credential,
  lockParts,
  requiredRemainder,
  type VestedAsset,
  type VestingDatum,
  vestedQuantity,
  vestingDatumToData,
  vestingScript,
} from "@contracts-library/meshjs";

import { bundledBlueprint } from "./blueprint.generated.js";

// StreamVault transaction builders.
//
// ContractsLibrary layer 1 ("Use"): datum encoding, schedule checks, redeemers
// and the transaction parts come from `@contracts-library/meshjs`. This module
// does not reimplement them. It reads the compiled validator from the CIP-57
// blueprint (the on-chain → off-chain contract) and checks that it is the same
// script the library builders spend.

export const LANGUAGE_VERSION = "V3" as const;

/** Title suffix of the spend validator in `blueprint/plutus.json`. */
export const VESTING_SPEND_TITLE = "linear_vesting.spend";

export type {
  Credential,
  VestedAsset,
  VestingDatum,
};

export { requiredRemainder, vestedQuantity, vestingDatumToData };

export type Blueprint = {
  validators: {
    title: string;
    compiledCode: string;
    hash?: string;
    [key: string]: unknown;
  }[];
  [key: string]: unknown;
};

export { bundledBlueprint };

export function hasBundledBlueprint(): boolean {
  return bundledBlueprint !== null;
}

export type VestingProvider = IFetcher & ISubmitter;

export type VestingScriptInfo = {
  /** Double-CBOR script bytes, the form Mesh spends. */
  code: string;
  /** Blake2b-224 payment credential. Matches the library script. */
  hash: string;
  /** Enterprise address of the script on `networkId`. */
  address: string;
};

/**
 * Script bytes, hash and address from a blueprint. Throws if the blueprint
 * validator is not the ContractsLibrary vesting script the builders spend:
 * a drift here would lock funds the library cannot claim.
 */
export function readVestingScript(
  blueprint: Blueprint,
  networkId: 0 | 1 = 0,
): VestingScriptInfo {
  const validator = blueprint.validators.find(
    (v) => v.title === VESTING_SPEND_TITLE || v.title.endsWith(`.${VESTING_SPEND_TITLE}`),
  );
  if (!validator) {
    const known = blueprint.validators.map((v) => v.title).join(", ") || "(none)";
    throw new Error(
      `Validator "${VESTING_SPEND_TITLE}" not found in blueprint. Available: ${known}`,
    );
  }

  const code = applyCborEncoding(validator.compiledCode);
  const hash = resolveScriptHash(code, LANGUAGE_VERSION);
  const libraryHash = resolveScriptHash(vestingScript().code, LANGUAGE_VERSION);
  if (hash !== libraryHash) {
    throw new Error(
      `Blueprint vesting script ${hash} does not match @contracts-library/meshjs ` +
        `(${libraryHash}). Rebuild on-chain against contracts-library-aiken v0.2.0.`,
    );
  }
  if (validator.hash !== undefined && validator.hash !== hash) {
    throw new Error(
      `Blueprint hash ${validator.hash} does not match the compiled script ${hash}.`,
    );
  }

  return {
    code,
    hash,
    address: serializePlutusScript({ code, version: LANGUAGE_VERSION }, undefined, networkId)
      .address as string,
  };
}

/** The vesting script bundled from `blueprint/plutus.json`. */
export function getBundledScript(networkId: 0 | 1 = 0): VestingScriptInfo {
  if (bundledBlueprint === null) {
    throw new Error(
      "No blueprint was bundled. Build the on-chain component " +
        "(just -f on-chain/Justfile build writes ../blueprint/plutus.json), then rebuild off-chain.",
    );
  }
  return readVestingScript(bundledBlueprint, networkId);
}

/** Payment credential of a bech32 address. Key or script; stake part is ignored. */
export function credentialFromAddress(bech32: string): Credential {
  const { pubKeyHash, scriptHash } = deserializeAddress(bech32);
  if (scriptHash) return { kind: "script", hash: scriptHash };
  if (pubKeyHash) return { kind: "key", hash: pubKeyHash };
  throw new Error(`Cannot read a payment credential from ${bech32}.`);
}

export function lovelaceOf(utxo: UTxO): bigint {
  const coin = utxo.output.amount.find((asset) => asset.unit === "lovelace");
  return BigInt(coin?.quantity ?? 0);
}

/**
 * Lovelace the beneficiary can take at `nowMs` without touching the unvested
 * remainder. `vestedQuantity` is the library schedule; this only subtracts it
 * from what the UTxO still holds.
 */
export function claimableLovelace(
  datum: VestingDatum,
  lockedLovelace: bigint,
  nowMs: number,
): bigint {
  const ada = datum.vesting.find((asset) => asset.policyId === "" && asset.assetName === "");
  if (ada === undefined) return 0n;
  const unvested =
    ada.total - vestedQuantity(ada.total, datum.startTime, datum.endTime, nowMs);
  const claimable = lockedLovelace - unvested;
  return claimable > 0n ? claimable : 0n;
}

/** Original ada total recorded in the datum, or 0 when the bundle has no ada. */
export function adaTotal(datum: VestingDatum): bigint {
  const ada = datum.vesting.find((asset) => asset.policyId === "" && asset.assetName === "");
  return ada?.total ?? 0n;
}

/**
 * Lock parts. Schedule and value checks are `lockParts` from the library.
 * The output address is the library script, which `readVestingScript` has
 * already required to be the blueprint script.
 */
export function lockTransactionParts(input: {
  datum: VestingDatum;
  networkId?: 0 | 1;
  lockAssets?: Asset[];
}): PartEntry[] {
  return lockParts({
    datum: input.datum,
    networkId: input.networkId ?? 0,
    lockAssets: input.lockAssets,
  });
}

/** Claim parts. Remainder math and the redeemer come from the library. */
export function claimTransactionParts(input: {
  vestingUtxo: UTxO;
  datum: VestingDatum;
  validFrom: number;
}): PartEntry[] {
  return claimParts({
    vestingUtxo: input.vestingUtxo,
    datum: input.datum,
    validFrom: input.validFrom,
  });
}

/** Cancel parts. The library rejects a `validFrom` before `recoveryTime`. */
export function cancelTransactionParts(input: {
  vestingUtxo: UTxO;
  datum: VestingDatum;
  validFrom: number;
}): PartEntry[] {
  return cancelParts({
    vestingUtxo: input.vestingUtxo,
    datum: input.datum,
    validFrom: input.validFrom,
  });
}

// --- reading a datum back off a UTxO ---------------------------------------
//
// Encoding is the library's `vestingDatumToData`. The decoder below is the
// inverse of that constructor layout (spec §3 / the library's datum.ts) so
// the CLI and frontend can list a UTxO. It does not validate the schedule.

type Unknown = unknown;

function asIndex(index: Unknown): number | undefined {
  if (typeof index === "bigint") return Number(index);
  if (typeof index === "number" && Number.isInteger(index)) return index;
  if (typeof index === "string" && /^\d+$/.test(index)) return Number(index);
  return undefined;
}

function asConstr(data: Unknown): { index: number; fields: Unknown[] } {
  if (data !== null && typeof data === "object") {
    const record = data as { alternative?: unknown; fields?: unknown };
    // `constructor` is an own field on Plutus JSON. Read it without going
    // through the prototype when the object has no such field.
    const rawIndex = Object.prototype.hasOwnProperty.call(data, "constructor")
      ? (data as { constructor: unknown }).constructor
      : record.alternative;
    const index = asIndex(rawIndex);
    if (index !== undefined && Array.isArray(record.fields)) {
      return { index, fields: record.fields };
    }
  }
  throw new Error("Vesting datum: expected a constructor.");
}

function asInt(data: Unknown): bigint {
  if (typeof data === "bigint") return data;
  if (typeof data === "number" && Number.isFinite(data)) return BigInt(Math.trunc(data));
  if (typeof data === "string" && /^-?\d+$/.test(data)) return BigInt(data);
  if (data !== null && typeof data === "object" && "int" in data) {
    return asInt((data as { int: Unknown }).int);
  }
  throw new Error("Vesting datum: expected an integer.");
}

function asBytes(data: Unknown): string {
  if (typeof data === "string") return data;
  if (data !== null && typeof data === "object" && "bytes" in data) {
    const bytes = (data as { bytes: Unknown }).bytes;
    if (typeof bytes === "string") return bytes;
  }
  throw new Error("Vesting datum: expected a byte string.");
}

function asList(data: Unknown): Unknown[] {
  if (Array.isArray(data)) return data;
  if (data !== null && typeof data === "object" && "list" in data) {
    const list = (data as { list: Unknown }).list;
    if (Array.isArray(list)) return list;
  }
  throw new Error("Vesting datum: expected a list.");
}

function parseCredential(data: Unknown): Credential {
  const constr = asConstr(data);
  const hash = asBytes(constr.fields[0]);
  if (constr.index === 0) return { kind: "key", hash };
  if (constr.index === 1) return { kind: "script", hash };
  throw new Error(`Vesting datum: unknown credential constructor ${constr.index}.`);
}

function parseVestedAsset(data: Unknown): VestedAsset {
  const constr = asConstr(data);
  if (constr.index !== 0 || constr.fields.length < 3) {
    throw new Error("Vesting datum: malformed vested asset.");
  }
  return {
    policyId: asBytes(constr.fields[0]),
    assetName: asBytes(constr.fields[1]),
    total: asInt(constr.fields[2]),
  };
}

/** Decode a vesting datum from Plutus data (Mesh JSON or constructor JSON). */
export function parseVestingDatum(data: Unknown): VestingDatum {
  const constr = asConstr(data);
  if (constr.index !== 0 || constr.fields.length < 6) {
    throw new Error("Vesting datum: malformed vesting datum.");
  }
  const startTime = asInt(constr.fields[3]);
  const endTime = asInt(constr.fields[4]);
  const recoveryTime = asInt(constr.fields[5]);
  return {
    beneficiary: parseCredential(constr.fields[0]),
    locker: parseCredential(constr.fields[1]),
    vesting: asList(constr.fields[2]).map(parseVestedAsset),
    startTime: Number(startTime),
    endTime: Number(endTime),
    recoveryTime: Number(recoveryTime),
  };
}

/** Decode the inline datum CBOR on a vesting UTxO. */
export function vestingDatumFromCbor(cbor: string): VestingDatum {
  return parseVestingDatum(deserializeDatum(cbor));
}

/** CBOR of a datum, via the library encoder. Used to test the decoder. */
export function vestingDatumCbor(datum: VestingDatum): string {
  return serializeData(vestingDatumToData(datum));
}

export type VestingPosition = {
  utxo: UTxO;
  datum: VestingDatum;
  lovelace: bigint;
};

export type VestingContractInput = {
  provider: VestingProvider;
  /** "preview" | "preprod" | "mainnet", or a devnet `customNetwork(...)`. */
  network: NetworkInput;
  wallet: TxWallet;
  /** 0 for test nets and the devnet, 1 for mainnet. Selects the script address. */
  networkId?: 0 | 1;
};

/**
 * Builds unsigned lock, claim and cancel transactions and reads vesting UTxOs.
 * Signing and submission stay on the wallet (`built.sign()`, `built.submit()`).
 */
export class VestingContract {
  readonly script: VestingScriptInfo;
  private readonly provider: VestingProvider;
  private readonly wallet: TxWallet;
  private readonly builder: TxBuilder;
  private readonly networkId: 0 | 1;

  constructor(input: VestingContractInput) {
    this.provider = input.provider;
    this.wallet = input.wallet;
    this.networkId = input.networkId ?? 0;
    this.script = getBundledScript(this.networkId);
    // One builder, one provider. Mesh caches the wallet's UTxOs on that
    // provider for 10s, and submit() clears the cache.
    this.builder = new TxBuilder({ network: input.network, provider: input.provider });
  }

  get scriptAddress(): string {
    return this.script.address;
  }

  lock = async (datum: VestingDatum, lockAssets?: Asset[]): Promise<BuiltTx> => {
    return this.builder.build(
      lockTransactionParts({ datum, networkId: this.networkId, lockAssets }),
      { payer: this.wallet },
    );
  };

  claim = async (utxo: UTxO, datum: VestingDatum, validFrom: number): Promise<BuiltTx> => {
    return this.builder.build(
      claimTransactionParts({ vestingUtxo: utxo, datum, validFrom }),
      { payer: this.wallet },
    );
  };

  cancel = async (utxo: UTxO, datum: VestingDatum, validFrom: number): Promise<BuiltTx> => {
    return this.builder.build(
      cancelTransactionParts({ vestingUtxo: utxo, datum, validFrom }),
      { payer: this.wallet },
    );
  };

  /** Every UTxO at the script address whose inline datum is a vesting datum. */
  listPositions = async (): Promise<VestingPosition[]> => {
    const utxos = await this.provider.fetchAddressUTxOs(this.script.address);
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
    return positions;
  };

  /** The vesting UTxO created as `txHash#outputIndex`. */
  getPosition = async (txHash: string, outputIndex: number): Promise<VestingPosition> => {
    const utxos = await this.provider.fetchUTxOs(txHash);
    const utxo = utxos.find((item) => item.input.outputIndex === outputIndex);
    if (utxo === undefined) {
      throw new Error(`No UTxO ${txHash}#${outputIndex}.`);
    }
    if (utxo.output.address !== this.script.address) {
      throw new Error(`${txHash}#${outputIndex} is not locked at the vesting script.`);
    }
    const cbor = utxo.output.plutusData;
    if (cbor === undefined) {
      throw new Error(`${txHash}#${outputIndex} has no inline datum.`);
    }
    return { utxo, datum: vestingDatumFromCbor(cbor), lovelace: lovelaceOf(utxo) };
  };
}
