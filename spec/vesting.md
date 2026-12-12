# StreamVault linear vesting

Condensed from the ContractsLibrary linear-vesting specification
(`vesting/linear`, contracts-library-aiken v0.2.0). The on-chain rules are
that library. This document is the protocol StreamVault locks, claims and
cancels against. Times are POSIX **milliseconds**.

## Actors

| Actor | Credential | What they can do |
|---|---|---|
| Locker | `beneficiary` is not theirs. They are the `locker` credential. | Creates the lock. After `recovery_time` they may `Cancel` and take whatever remains, including vested funds the beneficiary never claimed. They cannot cancel earlier, and they cannot claim. |
| Beneficiary | The `beneficiary` credential. | `Claim`s. Before `start_time` nothing is vested. Between `start_time` and `end_time` they can withdraw what has vested; the rest stays locked under the same datum. At or after `end_time` they can take the whole bundle. |

A credential is a verification key (authorizes by signing) or a script
(authorizes by being invoked in the same transaction). StreamVault's CLI and
frontend use key credentials.

## Datum

Inline only. A datum hash cannot be claimed. Written once at lock time and
copied verbatim onto every continuation.

| Field | Meaning |
|---|---|
| `beneficiary` | Who may claim. |
| `locker` | Who may cancel after recovery. |
| `vesting` | Original bundle: `(policy_id, asset_name, total)` per asset. Strictly ascending by `(policy, name)`, every `total >= 0`. Ada is `("", "")`. |
| `start_time` | Vesting begins. At and before this time, vested quantity is 0. |
| `end_time` | Vesting completes. At and after this time, the whole total has vested. |
| `recovery_time` | Locker may cancel only strictly after this time. Must be `> end_time`. |

A schedule that is not `start_time < end_time < recovery_time` can become
permanently stuck: `start_time >= end_time` can be neither claimed nor
cancelled. The off-chain builder rejects those locks. The validator does not
check the lock itself.

## Vesting function

For an asset with original total `T`:

```
vested(T, start, end, now) =
    0                                              if now <= start
    T                                              if now >= end
    floor( T * (now - start) / (end - start) )     otherwise
```

`now` is the **lower bound** of the transaction validity range. Because that
bound is at or before the real inclusion slot, and `vested` never decreases,
a claim cannot release more than has actually vested. The unvested remainder
that must stay locked is `T - vested(...)`.

## Actions

### Lock

No script runs. The locker pays a UTxO at the vesting script address with the
inline datum and at least `total` of every listed asset. Anything beyond those
totals is not schedule-protected: the beneficiary can take it on the first
partial claim. The reference builder rejects that surplus unless the caller
opts in.

### Claim

The beneficiary spends the vesting UTxO.

- **Partial** (`now < end_time`). A continuation must sit at the **same
  address** (payment and stake credential) with the **same datum**, holding at
  least the unvested remainder of every listed asset, and nothing else (no
  extra tokens, no reference script). If `k` inputs share that address and
  datum, there must be at least `k` such continuations, each holding the full
  remainder. That blocks spending one output against several inputs, and
  blocks merging several instances into one.
- **Full** (`now >= end_time`). No continuation is required.

### Cancel

The locker spends the vesting UTxO. The validity range must be **entirely
after** `recovery_time` (a lower bound equal to `recovery_time` fails). No
continuation. The locker receives whatever is left.

## Invariants

- **I1.** Only the beneficiary can claim.
- **I2.** A claim cannot release more than `vested(now)`, and cannot merge
  instances that share a datum.
- **I3.** A continuation copies the datum and the full address. The schedule
  and the stake credential do not change.
- **I4.** At `end_time` the remainder is zero, so the bundle can leave with no
  continuation.
- **I5.** Cancel needs the locker and `now > recovery_time`, with
  `start_time < end_time < recovery_time`.
- **I6.** The validator only constrains its own inputs, the matching
  continuations, the validity range, and the authorizer. It does not count
  unrelated inputs or outputs.
- **I7.** A well-formed lock (inline datum, ordered bundle, value covering
  each total, strictly increasing times) is the builder's job. The validator
  defends the spend either way.

## Redeemer

`Claim` and `Cancel` carry no fields. Constructor 0 is `Claim`, constructor 1
is `Cancel`.
