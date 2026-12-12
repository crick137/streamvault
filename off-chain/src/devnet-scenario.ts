import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { requiredRemainder, type VestingDatum } from "@contracts-library/meshjs";
import { MeshWallet, type UTxO, YaciProvider } from "@meshsdk/core";

import {
  credentialFromAddress,
  lovelaceOf,
  VestingContract,
  vestingDatumFromCbor,
} from "./contract.js";
import { chainNowMs, resolveNetwork, waitUntilChainTime, type VestingEnv } from "./node.js";

// End-to-end vesting flow against a Yaci devnet. Invoked by
// `devnet/integration.test.mjs` once the ephemeral devnet is up.
//
//   lock → partial claim at the midpoint → full claim at end_time
//   then a second lock, cancelled by the locker after recovery_time.
//
// Transaction parts come from `@contracts-library/meshjs` through VestingContract.
// Wallets are thrown away and funded from the local faucet. Nothing here is a secret.

const ADA = 1_000_000n;

const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();

function mnemonicOf(brewed: string[] | string): string[] {
  return Array.isArray(brewed) ? brewed : String(brewed).trim().split(/\s+/);
}

const wait = (ms: number) => new Promise((resolveWait) => setTimeout(resolveWait, ms));

async function poll<T>(
  fn: () => Promise<T>,
  ok: (value: T) => boolean,
  tries = 60,
  ms = 1_000,
): Promise<T> {
  let last!: T;
  for (let attempt = 0; attempt < tries; attempt++) {
    last = await fn();
    if (ok(last)) return last;
    await wait(ms);
  }
  throw new Error("Timed out waiting for the devnet to reach the expected state.");
}

async function confirmed(provider: YaciProvider, txHash: string): Promise<UTxO[]> {
  return poll(
    async () => {
      try {
        return await provider.fetchUTxOs(txHash);
      } catch {
        return [];
      }
    },
    (utxos) => utxos.length > 0,
    90,
    1_000,
  );
}

function scriptOutput(utxos: UTxO[], scriptAddress: string): UTxO | undefined {
  return utxos.find((utxo) => utxo.output.address === scriptAddress);
}

async function main(): Promise<void> {
  if (!indexerUrl) {
    throw new Error("INDEXER_URL is not set. The vesting scenario needs a running devnet.");
  }

  const provider = new YaciProvider(indexerUrl, adminUrl);
  const envForNetwork = {
    network: "preview",
    networkId: 0,
    provider: { kind: "yaci", url: indexerUrl, adminUrl },
    mnemonic: ["unused"],
  } satisfies VestingEnv;
  const network = await resolveNetwork(envForNetwork, provider);

  async function freshWallet(): Promise<{ wallet: MeshWallet; address: string; keyHash: string }> {
    const words = mnemonicOf(MeshWallet.brew());
    const wallet = new MeshWallet({
      networkId: 0,
      fetcher: provider,
      submitter: provider,
      key: { type: "mnemonic", words },
    });
    await wallet.init();
    const address = await wallet.getChangeAddress();
    // A small UTxO the builder can use as collateral, plus funds to lock and pay fees.
    await provider.addressTopup(address, "20");
    await provider.addressTopup(address, "10000");
    await poll(
      () => provider.fetchAddressUTxOs(address),
      (utxos) => utxos.length >= 2,
    );
    const credential = credentialFromAddress(address);
    if (credential.kind !== "key") throw new Error("Brewed wallet has no payment key.");
    return { wallet, address, keyHash: credential.hash };
  }

  console.log("Funding a locker and a beneficiary from the devnet faucet …");
  const locker = await freshWallet();
  const beneficiary = await freshWallet();
  const lockerContract = new VestingContract({
    provider,
    network,
    wallet: locker.wallet,
    networkId: 0,
  });
  const beneficiaryContract = new VestingContract({
    provider,
    network,
    wallet: beneficiary.wallet,
    networkId: 0,
  });
  const scriptAddress = lockerContract.scriptAddress;
  console.log(`Vesting script ${scriptAddress}`);

  // Schedule A: already halfway through, so a claim right now is partial.
  // End is soon enough that the full claim does not stretch the test.
  const now = await chainNowMs(provider);
  const scheduleA: VestingDatum = {
    beneficiary: { kind: "key", hash: beneficiary.keyHash },
    locker: { kind: "key", hash: locker.keyHash },
    vesting: [{ policyId: "", assetName: "", total: 100n * ADA }],
    startTime: now - 60_000,
    endTime: now + 90_000,
    recoveryTime: now + 180_000,
  };

  console.log("Locking 100 ADA for the beneficiary …");
  const lockA = await lockerContract.lock(scheduleA);
  await lockA.sign();
  await lockA.submit();
  const lockedUtxos = await confirmed(provider, lockA.txHash);
  const vestingUtxo = scriptOutput(lockedUtxos, scriptAddress);
  if (vestingUtxo === undefined) {
    throw new Error("Lock transaction produced no output at the vesting script.");
  }
  const decoded = vestingDatumFromCbor(vestingUtxo.output.plutusData ?? "");
  if (decoded.beneficiary.hash !== beneficiary.keyHash || decoded.endTime !== scheduleA.endTime) {
    throw new Error("Inline datum on the locked UTxO does not match the schedule.");
  }
  console.log(`✓ locked ${lockA.txHash}#${vestingUtxo.input.outputIndex}`);

  const claimNow = await chainNowMs(provider);
  if (claimNow <= scheduleA.startTime || claimNow >= scheduleA.endTime) {
    throw new Error(
      `Chain time ${claimNow} is outside the partial-claim window ` +
        `[${scheduleA.startTime}, ${scheduleA.endTime}).`,
    );
  }
  console.log("Claiming the vested half …");
  const partial = await beneficiaryContract.claim(vestingUtxo, scheduleA, claimNow);
  await partial.sign();
  await partial.submit();
  const partialUtxos = await confirmed(provider, partial.txHash);
  const continuation = scriptOutput(partialUtxos, scriptAddress);
  if (continuation === undefined) {
    throw new Error("Partial claim did not leave a continuation at the script.");
  }
  const required = requiredRemainder(scheduleA, claimNow).find(
    (asset) => asset.policyId === "" && asset.assetName === "",
  );
  if (required === undefined) throw new Error("Expected an unvested ada remainder.");
  const kept = lovelaceOf(continuation);
  if (kept < required.total) {
    throw new Error(`Continuation holds ${kept}, short of the required ${required.total}.`);
  }
  if (kept >= scheduleA.vesting[0]!.total) {
    throw new Error(`Partial claim released nothing; continuation still holds ${kept}.`);
  }
  console.log(
    `✓ partial claim kept ${kept} lovelace (required ${required.total}) in ${partial.txHash}`,
  );

  console.log("Waiting for end_time to claim the rest …");
  const fullNow = await waitUntilChainTime(provider, scheduleA.endTime + 2_000);
  const full = await beneficiaryContract.claim(continuation, scheduleA, fullNow);
  await full.sign();
  await full.submit();
  const fullUtxos = await confirmed(provider, full.txHash);
  if (scriptOutput(fullUtxos, scriptAddress) !== undefined) {
    throw new Error("Full claim left a continuation after end_time.");
  }
  console.log(`✓ full claim ${full.txHash} released the remainder`);

  // Schedule B: a second lock the locker cancels once recovery_time has passed.
  const nowB = await chainNowMs(provider);
  const scheduleB: VestingDatum = {
    beneficiary: { kind: "key", hash: beneficiary.keyHash },
    locker: { kind: "key", hash: locker.keyHash },
    vesting: [{ policyId: "", assetName: "", total: 40n * ADA }],
    startTime: nowB - 2_000,
    endTime: nowB + 8_000,
    recoveryTime: nowB + 14_000,
  };
  console.log("Locking a second bundle for the locker to cancel …");
  const lockB = await lockerContract.lock(scheduleB);
  await lockB.sign();
  await lockB.submit();
  const lockedB = scriptOutput(await confirmed(provider, lockB.txHash), scriptAddress);
  if (lockedB === undefined) throw new Error("Second lock produced no script output.");
  console.log(`✓ second lock ${lockB.txHash}#${lockedB.input.outputIndex}`);

  console.log("Waiting for recovery_time …");
  const cancelNow = await waitUntilChainTime(provider, scheduleB.recoveryTime + 2_000);
  const cancelled = await lockerContract.cancel(lockedB, scheduleB, cancelNow);
  await cancelled.sign();
  await cancelled.submit();
  const cancelUtxos = await confirmed(provider, cancelled.txHash);
  if (scriptOutput(cancelUtxos, scriptAddress) !== undefined) {
    throw new Error("Cancel left funds at the vesting script.");
  }
  console.log(`✓ locker cancelled ${cancelled.txHash} after recovery_time`);
  console.log("Vesting devnet scenario passed.");
}

const invokedDirectly =
  process.argv[1] !== undefined &&
  fileURLToPath(import.meta.url) === resolve(process.argv[1]);

if (invokedDirectly) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.stack ?? err.message : err);
    process.exit(1);
  });
}

export { main as runVestingDevnetScenario };
