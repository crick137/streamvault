import {
  adaTotal,
  claimableLovelace,
  type Credential,
  credentialFromAddress,
  getBundledScript,
  hasBundledBlueprint,
  type VestingDatum,
} from "./contract.js";
import {
  chainNowMs,
  createVestingContractFromEnv,
  loadEnv,
  topupOnDevnet,
} from "./node.js";

// Runnable entry point for `just dev` / `npm start` and the lock / claim /
// cancel / list commands. Transaction parts come from
// `@contracts-library/meshjs` via `VestingContract`.
//
//   npm start
//   npx tsx src/cli.ts lock <beneficiary> <lovelace> <start> <end> <recovery>
//   npx tsx src/cli.ts claim <txHash> <outputIndex>
//   npx tsx src/cli.ts cancel <txHash> <outputIndex>
//   npx tsx src/cli.ts list

function printStatus(): void {
  if (!hasBundledBlueprint()) {
    console.log("No blueprint bundled.");
    console.log(
      "Build the on-chain component first:  just -f ../on-chain/Justfile build",
    );
    return;
  }

  const script = getBundledScript(0);
  console.log("Bundled linear vesting script (ContractsLibrary):");
  console.log(`  hash:    ${script.hash}`);
  console.log(`  address: ${script.address}`);
  console.log("");

  const env = loadEnv();
  if (env.ok) {
    console.log("Environment ready.");
    console.log("Run a transaction:");
    console.log(
      "  npx tsx src/cli.ts lock <beneficiary> <lovelace> <startMs> <endMs> <recoveryMs>",
    );
    console.log("  npx tsx src/cli.ts claim <txHash> <outputIndex>");
    console.log("  npx tsx src/cli.ts cancel <txHash> <outputIndex>");
    console.log("  npx tsx src/cli.ts list");
  } else {
    console.log("To submit transactions, set the following (see .env.example):");
    for (const key of env.missing) console.log(`  - ${key}`);
  }
}

function requireEnv() {
  if (!hasBundledBlueprint()) {
    throw new Error(
      "No blueprint bundled. Build on-chain first: " +
        "just -f ../on-chain/Justfile build",
    );
  }
  const env = loadEnv();
  if (!env.ok) {
    throw new Error(
      `Missing required configuration: ${env.missing.join(", ")}. ` +
        "See .env.example.",
    );
  }
  return env.env;
}

/** A 56-hex key hash, or a bech32 address. The CLI signs with a key wallet. */
function beneficiaryCredential(input: string): Credential {
  if (/^[0-9a-fA-F]{56}$/.test(input)) {
    return { kind: "key", hash: input.toLowerCase() };
  }
  const credential = credentialFromAddress(input);
  if (credential.kind !== "key") {
    throw new Error(
      "The CLI locks for a key beneficiary. Pass an addr... address or a 56-hex key hash.",
    );
  }
  return credential;
}

/** POSIX milliseconds, or an ISO-8601 timestamp. */
function parseTime(input: string, label: string): number {
  if (/^\d+$/.test(input)) {
    const value = Number(input);
    if (!Number.isSafeInteger(value)) throw new Error(`${label} is out of range: ${input}`);
    return value;
  }
  const parsed = Date.parse(input);
  if (Number.isNaN(parsed)) {
    throw new Error(`${label} must be POSIX milliseconds or an ISO-8601 time, got ${input}`);
  }
  return parsed;
}

function parseLovelace(input: string): bigint {
  const cleaned = input.replace(/_/g, "");
  if (!/^\d+$/.test(cleaned)) throw new Error(`lovelace must be an integer, got ${input}`);
  return BigInt(cleaned);
}

function formatTime(ms: number): string {
  return `${new Date(ms).toISOString()} (${ms})`;
}

async function lock(
  beneficiary: string,
  lovelaceRaw: string,
  startRaw: string,
  endRaw: string,
  recoveryRaw: string,
): Promise<void> {
  const env = requireEnv();
  const { contract, wallet, provider } = await createVestingContractFromEnv({ env });
  const address = await wallet.getChangeAddress();
  const locker = credentialFromAddress(address);
  if (locker.kind !== "key") {
    throw new Error("The signing wallet has no payment key. The CLI cannot lock from it.");
  }

  const topped = await topupOnDevnet(provider, address, "10000");
  if (topped) console.log(`Funded ${address.slice(0, 20)}… from the devnet faucet.`);

  const datum: VestingDatum = {
    beneficiary: beneficiaryCredential(beneficiary),
    locker,
    vesting: [{ policyId: "", assetName: "", total: parseLovelace(lovelaceRaw) }],
    startTime: parseTime(startRaw, "start"),
    endTime: parseTime(endRaw, "end"),
    recoveryTime: parseTime(recoveryRaw, "recovery"),
  };

  const built = await contract.lock(datum);
  await built.sign();
  await built.submit();

  const position = (await provider.fetchUTxOs(built.txHash)).find(
    (utxo) => utxo.output.address === contract.scriptAddress,
  );
  console.log(`Locked ${datum.vesting[0]?.total} lovelace.`);
  console.log(`  tx: ${built.txHash}`);
  console.log(`  script: ${contract.scriptAddress}`);
  if (position) {
    console.log(`  output: ${built.txHash}#${position.input.outputIndex}`);
  }
  console.log("The beneficiary claims with:");
  console.log(`  npx tsx src/cli.ts claim ${built.txHash} ${position?.input.outputIndex ?? 0}`);
}

async function claim(txHash: string, indexRaw: string): Promise<void> {
  const env = requireEnv();
  const { contract, provider } = await createVestingContractFromEnv({ env });
  const position = await contract.getPosition(txHash, Number(indexRaw));
  const now = await chainNowMs(provider);
  const built = await contract.claim(position.utxo, position.datum, now);
  await built.sign();
  await built.submit();
  console.log("Claim submitted.");
  console.log(`  tx: ${built.txHash}`);
  console.log(`  valid from: ${formatTime(now)}`);
  console.log(
    `  claimable at that time: ${claimableLovelace(position.datum, position.lovelace, now)} lovelace`,
  );
}

async function cancel(txHash: string, indexRaw: string): Promise<void> {
  const env = requireEnv();
  const { contract, provider } = await createVestingContractFromEnv({ env });
  const position = await contract.getPosition(txHash, Number(indexRaw));
  const now = await chainNowMs(provider);
  if (now <= position.datum.recoveryTime) {
    throw new Error(
      `Chain time ${formatTime(now)} is not after recovery ${formatTime(position.datum.recoveryTime)}.`,
    );
  }
  const built = await contract.cancel(position.utxo, position.datum, now);
  await built.sign();
  await built.submit();
  console.log("Cancel submitted. The locker recovers the remaining bundle.");
  console.log(`  tx: ${built.txHash}`);
}

async function list(): Promise<void> {
  const env = requireEnv();
  const { contract, provider } = await createVestingContractFromEnv({ env });
  const now = await chainNowMs(provider);
  const positions = await contract.listPositions();
  console.log(`Script ${contract.scriptAddress}`);
  console.log(`Chain time ${formatTime(now)}`);
  if (positions.length === 0) {
    console.log("No vesting locks at the script address.");
    return;
  }
  for (const position of positions) {
    const { datum, utxo, lovelace } = position;
    console.log("");
    console.log(`${utxo.input.txHash}#${utxo.input.outputIndex}`);
    console.log(`  beneficiary: ${datum.beneficiary.kind}:${datum.beneficiary.hash}`);
    console.log(`  locker:      ${datum.locker.kind}:${datum.locker.hash}`);
    console.log(`  locked:      ${lovelace} lovelace (schedule total ${adaTotal(datum)})`);
    console.log(`  vested:      ${claimableLovelace(datum, lovelace, now)} lovelace claimable now`);
    console.log(`  start:       ${formatTime(datum.startTime)}`);
    console.log(`  end:         ${formatTime(datum.endTime)}`);
    console.log(`  recovery:    ${formatTime(datum.recoveryTime)}`);
  }
}

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);

  switch (command) {
    case undefined:
    case "status":
      printStatus();
      break;
    case "lock":
      if (args.length < 5) {
        throw new Error(
          "usage: lock <beneficiary> <lovelace> <startMs|ISO> <endMs|ISO> <recoveryMs|ISO>",
        );
      }
      await lock(args[0]!, args[1]!, args[2]!, args[3]!, args[4]!);
      break;
    case "claim":
      if (args.length < 2) throw new Error("usage: claim <txHash> <outputIndex>");
      await claim(args[0]!, args[1]!);
      break;
    case "cancel":
      if (args.length < 2) throw new Error("usage: cancel <txHash> <outputIndex>");
      await cancel(args[0]!, args[1]!);
      break;
    case "list":
      await list();
      break;
    default:
      throw new Error(
        `Unknown command "${command}". Use: status | lock | claim | cancel | list`,
      );
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
