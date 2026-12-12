// Library entry point. Re-exports the framework-agnostic core so the package
// can be imported from a backend or a frontend:
//
//   import { VestingContract, claimableLovelace } from "streamvault-off-chain";
//
// Node-only helpers (environment, mnemonic wallet) live behind the
// "streamvault-off-chain/node" subpath so they never reach a browser bundle.
export * from "./contract.js";
