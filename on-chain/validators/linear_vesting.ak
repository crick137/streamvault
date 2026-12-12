//// StreamVault linear vesting spend validator.
////
//// ContractsLibrary layer 1 ("Use"): the vesting rules live in
//// `contracts_library/vesting/linear` from
//// `input-output-hk/contracts-library-aiken` v0.2.0. This module only
//// dispatches `Claim` and `Cancel` onto those predicates. It is the same
//// wrapper as the library's reference validator
//// (`validators/linear_vesting.ak`). Do not fork the schedule here.

use aiken/interval
use cardano/address.{VerificationKey, from_script}
use cardano/assets
use cardano/transaction.{
  InlineDatum, Input, Output, OutputReference, Transaction, find_input,
  placeholder,
}
use contracts_library/vesting/linear
use contracts_library/vesting/types.{
  Cancel, Claim, VestedAsset, VestingDatum, VestingRedeemer,
}

validator linear_vesting {
  spend(
    datum: Option<VestingDatum>,
    redeemer: VestingRedeemer,
    own_ref: OutputReference,
    self: Transaction,
  ) {
    expect Some(vesting_datum) = datum
    when redeemer is {
      Claim -> {
        expect Some(own_input) = find_input(self.inputs, own_ref)
        linear.validate_claim(vesting_datum, own_input.output, self)
      }
      Cancel -> linear.validate_cancel(vesting_datum, self)
    }
  }

  else(_) {
    fail
  }
}

// --------------------------------- TESTS --------------------------------------
//
// These exercise the wrapped validator (not the library functions directly).
// Schedule used throughout: 100 lovelace, start 1000, end 2000, recovery 3000.
// At now = 1500 exactly half has vested. Before start, vested is 0.

const beneficiary_key =
  #"11111111111111111111111111111111111111111111111111111111"

const locker_key = #"44444444444444444444444444444444444444444444444444444444"

const stranger_key = #"55555555555555555555555555555555555555555555555555555555"

const own_script = #"99999999999999999999999999999999999999999999999999999999"

const tx_id =
  #"0000000000000000000000000000000000000000000000000000000000000000"

fn datum() -> VestingDatum {
  VestingDatum {
    beneficiary: VerificationKey(beneficiary_key),
    locker: VerificationKey(locker_key),
    vesting: [VestedAsset { policy: "", name: "", total: 100 }],
    start_time: 1000,
    end_time: 2000,
    recovery_time: 3000,
  }
}

fn input_with(d: VestingDatum, lovelace: Int, index: Int) -> Input {
  Input {
    output_reference: OutputReference {
      transaction_id: tx_id,
      output_index: index,
    },
    output: Output {
      address: from_script(own_script),
      value: assets.from_lovelace(lovelace),
      datum: InlineDatum(d),
      reference_script: None,
    },
  }
}

fn continuation(d: VestingDatum, lovelace: Int) -> Output {
  Output {
    address: from_script(own_script),
    value: assets.from_lovelace(lovelace),
    datum: InlineDatum(d),
    reference_script: None,
  }
}

fn tx_at(
  now: Int,
  inputs: List<Input>,
  outputs: List<Output>,
  signatories: List<ByteArray>,
) -> Transaction {
  Transaction {
    ..placeholder,
    inputs,
    outputs,
    validity_range: interval.after(now),
    extra_signatories: signatories,
  }
}

fn spend_claim(now: Int, kept: Int, signer: ByteArray) -> Bool {
  let input = input_with(datum(), 100, 0)
  let outputs = if kept > 0 { [continuation(datum(), kept)] } else { [] }
  linear_vesting.spend(
    Some(datum()),
    Claim,
    input.output_reference,
    tx_at(now, [input], outputs, [signer]),
  )
}

// Claim before start_time vests nothing: the full bundle must stay locked.
test claim_before_start_vests_nothing() {
  spend_claim(999, 100, beneficiary_key) && spend_claim(
    datum().start_time,
    100,
    beneficiary_key,
  )
}

test claim_before_start_cannot_withdraw() fail {
  spend_claim(999, 99, beneficiary_key)
}

// Mid-schedule: floor(100 * (1500 - 1000) / (2000 - 1000)) = 50 vested,
// so 50 must remain. A non-divisible schedule floors rather than rounding up.
test partial_claim_keeps_unvested_half() {
  spend_claim(1500, 50, beneficiary_key)
}

test partial_claim_floors_vested_quantity() {
  let total = 10
  let start = 0
  let end = 3
  let now = 1
  // floor(10 * 1 / 3) = 3 vested, so 7 must remain.
  let d =
    VestingDatum { ..datum(), vesting: [VestedAsset { policy: "", name: "", total }], start_time: start, end_time: end }
  let input = input_with(d, total, 0)
  linear_vesting.spend(
    Some(d),
    Claim,
    input.output_reference,
    tx_at(now, [input], [continuation(d, 7)], [beneficiary_key]),
  )
}

test partial_claim_over_release_fails() fail {
  spend_claim(1500, 49, beneficiary_key)
}

// At end_time the whole bundle is vested, so no continuation is required.
test full_claim_at_end_time() {
  spend_claim(datum().end_time, 0, beneficiary_key)
}

test full_claim_after_end_time() {
  spend_claim(datum().end_time + 1, 0, beneficiary_key)
}

test cancel_before_recovery_time_fails() fail {
  let input = input_with(datum(), 100, 0)
  linear_vesting.spend(
    Some(datum()),
    Cancel,
    input.output_reference,
    tx_at(datum().recovery_time - 1, [input], [], [locker_key]),
  )
}

// A lower bound exactly at recovery_time is not strictly after it.
test cancel_at_recovery_time_fails() fail {
  let input = input_with(datum(), 100, 0)
  linear_vesting.spend(
    Some(datum()),
    Cancel,
    input.output_reference,
    tx_at(datum().recovery_time, [input], [], [locker_key]),
  )
}

test cancel_after_recovery_time_ok() {
  let input = input_with(datum(), 100, 0)
  linear_vesting.spend(
    Some(datum()),
    Cancel,
    input.output_reference,
    tx_at(datum().recovery_time + 1, [input], [], [locker_key]),
  )
}

test wrong_beneficiary_claim_fails() fail {
  spend_claim(1500, 50, stranger_key)
}

test locker_cannot_claim() fail {
  spend_claim(1500, 50, locker_key)
}

// A continuation that rewrites the schedule is not a continuation, so the
// unvested remainder is not preserved.
test datum_tamper_fails() fail {
  let input = input_with(datum(), 100, 0)
  let tampered = VestingDatum { ..datum(), end_time: datum().start_time + 1 }
  linear_vesting.spend(
    Some(datum()),
    Claim,
    input.output_reference,
    tx_at(
      1500,
      [input],
      [continuation(tampered, 100)],
      [beneficiary_key],
    ),
  )
}
