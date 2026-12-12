// Devnet integration test for StreamVault linear vesting.
//
//   • No INDEXER_URL, or the devnet is unreachable
//        → explain how to start it and PASS. `just test` stays green when
//          yaci-devkit is not installed.
//   • Devnet is up
//        → lock for a beneficiary, claim a partial amount mid-schedule, claim
//          the rest at end_time, then cancel a second lock after recovery_time.
//
// The transaction flow lives in ../off-chain/src/devnet-scenario.ts and uses
// the ContractsLibrary MeshJS vesting builders. This file stays free of npm
// dependencies: it checks the indexer, then runs that scenario with tsx.
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const envPath = resolve(projectRoot, ".env");
const blueprintPath = resolve(projectRoot, "blueprint", "plutus.json");
const scenarioPath = resolve(projectRoot, "off-chain", "src", "devnet-scenario.ts");
const tsxPath = resolve(projectRoot, "off-chain", "node_modules", "tsx", "dist", "cli.mjs");

/** Minimal .env reader: `KEY=value` lines, last wins, no interpolation. */
function readEnv(path) {
  const env = {};
  if (!existsSync(path)) return env;
  for (const line of readFileSync(path, "utf-8").split("\n")) {
    const match = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
    if (match) env[match[1]] = match[2].trim();
  }
  return env;
}

function pass(msg) {
  console.log(`✓ ${msg}`);
}

function skip(msg) {
  console.log(`• ${msg}`);
}

function fail(msg) {
  console.error(`✗ ${msg}`);
  process.exit(1);
}

const fileEnv = readEnv(envPath);
const indexerUrl = (process.env.INDEXER_URL ?? fileEnv.INDEXER_URL ?? "").trim();
const requireDevnet = (process.env.CARDANO_INIT_REQUIRE_DEVNET ?? "").trim() !== "";

if (!indexerUrl) {
  if (requireDevnet) {
    fail("No INDEXER_URL, but CARDANO_INIT_REQUIRE_DEVNET is set — a live devnet was required.");
  }
  skip("No INDEXER_URL in ../.env — no local devnet configured.");
  console.log("  Start one with:  just dev   (writes INDEXER_URL into ../.env)");
  console.log("  Skipping the vesting integration test.");
  process.exit(0);
}

const base = indexerUrl.endsWith("/") ? indexerUrl : `${indexerUrl}/`;

async function getJson(path) {
  const url = `${base}${path}`;
  let lastErr;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
      if (!res.ok) fail(`GET ${path} returned HTTP ${res.status}`);
      return res.json();
    } catch (err) {
      lastErr = err;
      if (attempt < 3) await new Promise((r) => setTimeout(r, 3_000));
    }
  }
  if (requireDevnet) {
    fail(
      `Devnet required (CARDANO_INIT_REQUIRE_DEVNET) but ${path} is unreachable (${lastErr?.code ?? lastErr?.name ?? "error"}).`,
    );
  }
  skip(`Devnet path ${path} is not reachable (${lastErr?.code ?? lastErr?.name ?? "error"}).`);
  console.log("  `just test` starts a devnet automatically; or run one with `just dev`.");
  console.log("  Skipping the vesting integration test.");
  process.exit(0);
}

function runScenario() {
  if (!existsSync(scenarioPath)) fail(`Missing vesting scenario: ${scenarioPath}`);
  if (!existsSync(tsxPath)) {
    fail(
      "off-chain dependencies are not installed, so the vesting scenario cannot run. " +
        "Run: just -f off-chain/Justfile build",
    );
  }
  return new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, [tsxPath, "src/devnet-scenario.ts"], {
      cwd: resolve(projectRoot, "off-chain"),
      env: process.env,
      stdio: "inherit",
    });
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code === 0) resolvePromise();
      else reject(new Error(`vesting devnet scenario exited with status ${code}`));
    });
  });
}

async function main() {
  console.log("Testing StreamVault linear vesting on the Yaci devnet.");

  const block = await getJson("blocks/latest");
  if (typeof block.hash !== "string" || typeof block.slot !== "number") {
    fail(`Latest block missing expected fields: ${JSON.stringify(block).slice(0, 200)}`);
  }
  pass(
    `Indexer serving the chain (latest block: hash=${block.hash}, height=${block.height}, slot=${block.slot}).`,
  );

  if (!existsSync(blueprintPath)) {
    fail("blueprint/plutus.json is missing. Build the on-chain component first: just build");
  }
  let blueprint;
  try {
    blueprint = JSON.parse(readFileSync(blueprintPath, "utf-8"));
  } catch (err) {
    fail(`blueprint/plutus.json is not valid JSON: ${err.message}`);
  }
  const validators = Array.isArray(blueprint.validators) ? blueprint.validators : [];
  const spend = validators.find(
    (validator) =>
      validator.title === "linear_vesting.spend" ||
      String(validator.title).endsWith(".linear_vesting.spend"),
  );
  if (!spend) {
    const known = validators.map((validator) => validator.title).join(", ") || "(none)";
    fail(`Blueprint has no linear_vesting.spend validator. Available: ${known}`);
  }
  pass(`Blueprint vesting script ${spend.hash ?? "(no hash)"}.`);

  await runScenario();
  console.log("\nVesting integration test passed.");
}

main().catch((err) => {
  fail(err instanceof Error ? err.message : String(err));
});
