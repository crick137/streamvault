import {
  getBundledScript,
  hasBundledBlueprint,
  readVestingScript,
  type Blueprint,
  type VestingScriptInfo,
} from "streamvault-off-chain";

import blueprintJson from "../../blueprint/plutus.json";

// The script address is read from blueprint/plutus.json, the on-chain →
// off-chain contract. `readVestingScript` refuses a blueprint that is not the
// ContractsLibrary vesting script. The off-chain bundle must be that same
// file, because lock / claim / cancel spend the bundled script.

export function loadVestingScript(networkId: 0 | 1): VestingScriptInfo {
  const fromFile = readVestingScript(blueprintJson as Blueprint, networkId);
  if (!hasBundledBlueprint()) {
    throw new Error(
      "The off-chain library has no bundled blueprint. Run `just build`, then start the frontend again.",
    );
  }
  const bundled = getBundledScript(networkId);
  if (bundled.hash !== fromFile.hash || bundled.address !== fromFile.address) {
    throw new Error(
      "blueprint/plutus.json does not match the script bundled into the off-chain library. Run `just build`.",
    );
  }
  return fromFile;
}
