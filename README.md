# StreamVault

StreamVault is a linear-vesting dApp for Cardano. A locker locks assets for a
beneficiary. The vested amount grows linearly from `start_time` to `end_time`.
The beneficiary claims what has vested. After `recovery_time` the locker can
cancel and take whatever is left, including funds the beneficiary never claimed.

Times are POSIX milliseconds. The protocol is specified in [`spec/vesting.md`](spec/vesting.md).

## Team

Solo — Wang Jiahao.

## ContractsLibrary and hackathon work

The vesting validator comes from ContractsLibrary (layer 1, used as-is). On-chain
that is `input-output-hk/contracts-library-aiken` v0.2.0 (`vesting/linear`),
wired in through `on-chain/validators/linear_vesting.ak`. Off-chain, datum
encoding and the lock, claim, and cancel transaction parts come from
`@contracts-library/meshjs`. StreamVault does not reimplement those rules.

The application, tests, and frontend are new work for this hackathon: the
blueprint check, the MeshJS CLI, the Aiken and off-chain unit tests, the devnet
scenario, the specification, and the preprod UI.

## How to run

From the repository root, with `aiken`, `just`, and Node 22+ on `PATH`:

```bash
just build      # validator, off-chain library, and the frontend
just test       # on-chain tests, off-chain tests, then a throwaway devnet
just frontend   # preprod UI (see frontend/.env.example)
just clean      # remove build artifacts
```

`just test` starts a Yaci devnet, locks 100 ADA, claims a partial amount
mid-schedule, claims the rest at `end_time`, cancels a second lock after
`recovery_time`, and tears the devnet down. It skips that scenario only when
`yaci-devkit` is not installed.

The CLI signs with a key from `off-chain/.env` (copy `off-chain/.env.example`).
On a devnet, start one with `just -f devnet/Justfile dev` so the root `.env`
gets `INDEXER_URL`. Then, from `off-chain/`:

```bash
npx tsx src/cli.ts lock <beneficiary> <lovelace> <startMs> <endMs> <recoveryMs>
npx tsx src/cli.ts claim <txHash> <outputIndex>
npx tsx src/cli.ts cancel <txHash> <outputIndex>
npx tsx src/cli.ts list
```

## Preprod

The frontend targets preprod. Copy `frontend/.env.example` to `frontend/.env`
and set `VITE_BLOCKFROST_PROJECT_ID` (a Blockfrost preprod project id) or
`VITE_DEMETER_API_KEY`. Then `just frontend` serves the UI. It reads the
compiled script from `blueprint/plutus.json` (produced by `just build`).

These identifiers are filled in after that deployment:

- Script address: TODO
- Policy ID: TODO
