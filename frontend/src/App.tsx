import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { BrowserWallet } from "@meshsdk/core";
import {
  claimableLovelace,
  credentialFromAddress,
  type Credential,
  type VestingDatum,
  type VestingPosition,
  VestingContract,
} from "streamvault-off-chain";

import { loadVestingScript } from "./blueprint.js";
import { chainNowMs, createProvider, listPositions } from "./chain.js";
import {
  configFromVite,
  isNetworkChoice,
  isProviderSpec,
  type NetworkChoice,
  type NetworkName,
} from "./config.js";
import { PHASE_LABEL, positionView } from "./positions.js";
import {
  formatLovelace,
  formatTime,
  fromLocalInput,
  messageOf,
  MIN_LOCK_LOVELACE,
  parseAda,
  scheduleError,
  shortText,
  toLocalInput,
} from "./schedule.js";

// StreamVault preprod UI.
//
// ContractsLibrary layer 1 ("Use"): datum encoding, the vesting schedule and
// the lock / claim / cancel transaction parts come from
// `@contracts-library/meshjs` through `streamvault-off-chain`. This file wires
// a CIP-30 wallet to those builders and reads the script address from
// `blueprint/plutus.json`.

type Notice = { kind: "ok" | "error"; text: string; txHash?: string };

type InstalledWallet = { id: string; name: string; icon: string; version: string };

type Session = {
  walletId: string;
  walletName: string;
  address: string;
  credential: Credential;
  networkId: number;
  api: BrowserWallet["walletInstance"];
};

function readInstalledWallets(): InstalledWallet[] {
  return BrowserWallet.getInstalledWallets().map((wallet) => {
    const withId = wallet as InstalledWallet;
    return {
      id: withId.id || wallet.name,
      name: wallet.name,
      icon: wallet.icon,
      version: wallet.version,
    };
  });
}

function sameCredential(left: Credential, right: Credential): boolean {
  return left.kind === right.kind && left.hash.toLowerCase() === right.hash.toLowerCase();
}

function txUrl(network: NetworkName, hash: string): string {
  if (network === "mainnet") return `https://cardanoscan.io/transaction/${hash}`;
  return `https://${network}.cardanoscan.io/transaction/${hash}`;
}

function defaultSchedule(): { start: string; end: string; recovery: string } {
  const start = Date.now();
  const day = 24 * 60 * 60 * 1000;
  return {
    start: toLocalInput(start),
    end: toLocalInput(start + 30 * day),
    recovery: toLocalInput(start + 44 * day),
  };
}

export function App() {
  const boot = useMemo(() => configFromVite(), []);
  const network = isNetworkChoice(boot.network) ? boot.network : null;
  const providerSpec = isProviderSpec(boot.provider) ? boot.provider : null;
  const provider = useMemo(
    () => (providerSpec === null ? null : createProvider(providerSpec)),
    [providerSpec],
  );

  const script = useMemo(() => {
    if (!isNetworkChoice(boot.network)) {
      return { ok: false as const, message: boot.network.message };
    }
    try {
      return { ok: true as const, info: loadVestingScript(boot.network.networkId) };
    } catch (error) {
      return { ok: false as const, message: messageOf(error) };
    }
  }, [boot.network]);

  const [wallets, setWallets] = useState<InstalledWallet[]>([]);
  const [session, setSession] = useState<Session | null>(null);
  const [connecting, setConnecting] = useState<string | null>(null);
  const [positions, setPositions] = useState<VestingPosition[]>([]);
  const [listError, setListError] = useState<string | null>(null);
  const [listing, setListing] = useState(false);
  const [chainMs, setChainMs] = useState<number | null>(null);
  const [syncedAt, setSyncedAt] = useState<number | null>(null);
  const [tick, setTick] = useState(0);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const defaults = useMemo(() => defaultSchedule(), []);
  const [beneficiary, setBeneficiary] = useState("");
  const [amount, setAmount] = useState("");
  const [startInput, setStartInput] = useState(defaults.start);
  const [endInput, setEndInput] = useState(defaults.end);
  const [recoveryInput, setRecoveryInput] = useState(defaults.recovery);

  useEffect(() => {
    const read = () => setWallets(readInstalledWallets());
    read();
    const later = window.setTimeout(read, 600);
    return () => window.clearTimeout(later);
  }, []);

  useEffect(() => {
    const id = window.setInterval(() => setTick((value) => value + 1), 1000);
    return () => window.clearInterval(id);
  }, []);

  const refresh = useCallback(async () => {
    if (provider === null || !script.ok) return;
    setListing(true);
    try {
      const [nextPositions, tip] = await Promise.all([
        listPositions(provider, script.info.address),
        chainNowMs(provider),
      ]);
      setPositions(nextPositions);
      setChainMs(tip);
      setSyncedAt(Date.now());
      setListError(null);
    } catch (error) {
      setListError(messageOf(error));
    } finally {
      setListing(false);
    }
  }, [provider, script]);

  useEffect(() => {
    void refresh();
    const id = window.setInterval(() => void refresh(), 20_000);
    return () => window.clearInterval(id);
  }, [refresh]);

  const nowMs =
    chainMs === null || syncedAt === null ? null : chainMs + (Date.now() - syncedAt);
  void tick;

  const networkOk = session !== null && network !== null && session.networkId === network.networkId;

  async function connect(wallet: InstalledWallet): Promise<void> {
    if (network === null) return;
    setConnecting(wallet.id);
    setNotice(null);
    try {
      const browser = await BrowserWallet.enable(wallet.id);
      const [address, walletNetwork] = await Promise.all([
        browser.getChangeAddress(),
        browser.getNetworkId(),
      ]);
      setSession({
        walletId: wallet.id,
        walletName: wallet.name,
        address,
        credential: credentialFromAddress(address),
        networkId: walletNetwork,
        api: browser.walletInstance,
      });
      if (walletNetwork !== network.networkId) {
        setNotice({
          kind: "error",
          text: `This wallet is on network id ${walletNetwork}. Switch it to ${network.name} (id ${network.networkId}) before locking, claiming or cancelling.`,
        });
      }
    } catch (error) {
      setNotice({ kind: "error", text: messageOf(error) });
    } finally {
      setConnecting(null);
    }
  }

  async function onLock(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (session === null || provider === null || network === null || !script.ok) return;
    setNotice(null);
    if (!networkOk) {
      setNotice({
        kind: "error",
        text: `Switch the wallet to ${network.name} before locking.`,
      });
      return;
    }
    const lovelace = parseAda(amount);
    if (lovelace === null) {
      setNotice({ kind: "error", text: "Enter an ADA amount with up to 6 decimal places." });
      return;
    }
    if (lovelace < MIN_LOCK_LOVELACE) {
      setNotice({
        kind: "error",
        text: `Lock at least ${formatLovelace(MIN_LOCK_LOVELACE)} ADA. A smaller output is padded to the min-UTxO floor, and that padding is not on the schedule.`,
      });
      return;
    }
    const start = fromLocalInput(startInput);
    const end = fromLocalInput(endInput);
    const recovery = fromLocalInput(recoveryInput);
    if (start === null || end === null || recovery === null) {
      setNotice({ kind: "error", text: "Set a start, an end and a recovery time." });
      return;
    }
    const timing = scheduleError(start, end, recovery);
    if (timing !== null) {
      setNotice({ kind: "error", text: timing });
      return;
    }
    let beneficiaryCredential: Credential;
    try {
      beneficiaryCredential = credentialFromAddress(beneficiary.trim());
    } catch {
      setNotice({ kind: "error", text: "Beneficiary must be a bech32 Cardano address." });
      return;
    }
    if (session.credential.kind !== "key") {
      setNotice({ kind: "error", text: "The connected wallet has no payment key to lock from." });
      return;
    }

    setBusy("lock");
    try {
      const contract = contractFor(provider, session, network);
      const datum: VestingDatum = {
        beneficiary: beneficiaryCredential,
        locker: session.credential,
        vesting: [{ policyId: "", assetName: "", total: lovelace }],
        startTime: start,
        endTime: end,
        recoveryTime: recovery,
      };
      const built = await contract.lock(datum);
      await built.sign();
      await built.submit();
      setNotice({
        kind: "ok",
        text: `Locked ${formatLovelace(lovelace)} ADA.`,
        txHash: built.txHash,
      });
      await refresh();
    } catch (error) {
      setNotice({ kind: "error", text: messageOf(error) });
    } finally {
      setBusy(null);
    }
  }

  async function onClaim(position: VestingPosition): Promise<void> {
    if (session === null || provider === null || network === null) return;
    setNotice(null);
    setBusy(`claim:${position.utxo.input.txHash}#${position.utxo.input.outputIndex}`);
    try {
      const now = await chainNowMs(provider);
      if (claimableLovelace(position.datum, position.lovelace, now) <= 0n) {
        setNotice({ kind: "error", text: "Nothing is claimable at the current chain time." });
        return;
      }
      const contract = contractFor(provider, session, network);
      const built = await contract.claim(position.utxo, position.datum, now);
      await built.sign();
      await built.submit();
      setNotice({ kind: "ok", text: "Claim submitted.", txHash: built.txHash });
      await refresh();
    } catch (error) {
      setNotice({ kind: "error", text: messageOf(error) });
    } finally {
      setBusy(null);
    }
  }

  async function onCancel(position: VestingPosition): Promise<void> {
    if (session === null || provider === null || network === null) return;
    setNotice(null);
    setBusy(`cancel:${position.utxo.input.txHash}#${position.utxo.input.outputIndex}`);
    try {
      const now = await chainNowMs(provider);
      if (now <= position.datum.recoveryTime) {
        setNotice({
          kind: "error",
          text: `Chain time is ${formatTime(now)}. Cancel is allowed only after ${formatTime(position.datum.recoveryTime)}.`,
        });
        return;
      }
      const contract = contractFor(provider, session, network);
      const built = await contract.cancel(position.utxo, position.datum, now);
      await built.sign();
      await built.submit();
      setNotice({ kind: "ok", text: "Cancel submitted. The remainder returns to the locker.", txHash: built.txHash });
      await refresh();
    } catch (error) {
      setNotice({ kind: "error", text: messageOf(error) });
    } finally {
      setBusy(null);
    }
  }

  async function copyAddress(address: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(address);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      setNotice({ kind: "error", text: "Could not copy the script address." });
    }
  }

  return (
    <div className="page">
      <header className="top">
        <div className="brand">
          <p className="mark">StreamVault</p>
          <p className="tag">Linear vesting on Cardano</p>
        </div>
        <div className="net">
          <span className="pill">{network?.name ?? "network"}</span>
          {script.ok ? (
            <button type="button" className="ghost" onClick={() => void copyAddress(script.info.address)}>
              {copied ? "Copied" : shortText(script.info.address, 14, 8)}
            </button>
          ) : null}
        </div>
      </header>

      {!script.ok ? <p className="banner error">{script.message}</p> : null}
      {network !== null && providerSpec === null && "message" in boot.provider ? (
        <p className="banner warn">{boot.provider.message}</p>
      ) : null}
      {notice !== null ? (
        <p className={`banner ${notice.kind === "ok" ? "ok" : "error"}`} role="status">
          {notice.text}
          {notice.txHash !== undefined && network !== null ? (
            <>
              {" "}
              <a href={txUrl(network.name, notice.txHash)} target="_blank" rel="noreferrer">
                {shortText(notice.txHash, 8, 6)}
              </a>
            </>
          ) : null}
        </p>
      ) : null}

      <section className="grid">
        <form className="panel" onSubmit={(event) => void onLock(event)}>
          <h2>Lock</h2>
          <p className="lede">
            The connected wallet is the locker. The beneficiary claims what has vested. After
            recovery, the locker can take whatever is left.
          </p>
          <label>
            Beneficiary address
            <input
              value={beneficiary}
              onChange={(event) => setBeneficiary(event.target.value)}
              placeholder="addr_test1…"
              autoComplete="off"
              spellCheck={false}
            />
          </label>
          <button
            type="button"
            className="text"
            disabled={session === null}
            onClick={() => session !== null && setBeneficiary(session.address)}
          >
            Use my address
          </button>
          <label>
            Amount (ADA)
            <input
              inputMode="decimal"
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
              placeholder="10"
            />
          </label>
          <div className="times">
            <label>
              Start
              <input type="datetime-local" value={startInput} onChange={(event) => setStartInput(event.target.value)} />
            </label>
            <label>
              End
              <input type="datetime-local" value={endInput} onChange={(event) => setEndInput(event.target.value)} />
            </label>
            <label>
              Recovery
              <input
                type="datetime-local"
                value={recoveryInput}
                onChange={(event) => setRecoveryInput(event.target.value)}
              />
            </label>
          </div>
          <button type="submit" className="primary" disabled={session === null || busy !== null || provider === null}>
            {busy === "lock" ? "Waiting for the wallet…" : "Lock funds"}
          </button>
          {session === null ? <p className="hint">Connect a CIP-30 wallet to submit. The list below stays readable without one.</p> : null}
        </form>

        <aside className="panel">
          <h2>Wallet</h2>
          {session === null ? (
            <>
              <p className="lede">A CIP-30 wallet on {network?.name ?? "the configured network"} signs lock, claim and cancel.</p>
              {wallets.length === 0 ? (
                <p className="hint">
                  No wallet extension is installed in this browser. Install Eternl, Lace or Flint,
                  switch it to {network?.name ?? "preprod"}, then look again. Until then, submit
                  transactions with the off-chain CLI.
                </p>
              ) : (
                <ul className="wallets">
                  {wallets.map((wallet) => (
                    <li key={wallet.id}>
                      <button type="button" onClick={() => void connect(wallet)} disabled={connecting !== null}>
                        <img src={wallet.icon} alt="" width={24} height={24} />
                        {connecting === wallet.id ? "Connecting…" : wallet.name}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <button type="button" className="text" onClick={() => setWallets(readInstalledWallets())}>
                Look for wallets again
              </button>
            </>
          ) : (
            <>
              <p className="lede">{session.walletName}</p>
              <p className="mono">{session.address}</p>
              <p className={networkOk ? "hint" : "hint bad"}>
                {networkOk
                  ? `Network id ${session.networkId} matches ${network?.name}. Preview and preprod share id 0 — the wallet menu must say ${network?.name}.`
                  : `Network id ${session.networkId} does not match ${network?.name}.`}
              </p>
              <button type="button" className="text" onClick={() => setSession(null)}>
                Disconnect
              </button>
            </>
          )}
        </aside>
      </section>

      <section className="panel wide">
        <div className="row">
          <h2>Locks</h2>
          <button type="button" className="text" onClick={() => void refresh()} disabled={provider === null || listing}>
            {listing ? "Refreshing…" : "Refresh"}
          </button>
        </div>
        <p className="lede">
          {nowMs === null
            ? "Vested and claimable amounts update from the chain tip."
            : `Chain time about ${formatTime(nowMs)}. Amounts move with that clock.`}
          {script.ok ? ` Script hash ${shortText(script.info.hash, 8, 6)}.` : ""}
        </p>
        {listError !== null ? <p className="banner error">{listError}</p> : null}
        {provider === null ? (
          <p className="hint">Locks appear here once a provider key is set.</p>
        ) : positions.length === 0 && listError === null ? (
          <p className="hint">{listing ? "Reading the script address…" : "No vesting locks at this script address."}</p>
        ) : (
          <ul className="locks">
            {positions.map((position) => {
              const key = `${position.utxo.input.txHash}#${position.utxo.input.outputIndex}`;
              const view = nowMs === null ? null : positionView(position.datum, position.lovelace, nowMs);
              const mineBeneficiary =
                session !== null && sameCredential(session.credential, position.datum.beneficiary);
              const mineLocker = session !== null && sameCredential(session.credential, position.datum.locker);
              const claimableNow = view !== null && view.claimable > 0n;
              const canCancel = view !== null && view.phase === "recoverable";
              return (
                <li key={key} className="lock">
                  <div className="row">
                    <strong className="mono">{shortText(key, 8, 8)}</strong>
                    <span className={`phase ${view?.phase ?? "waiting"}`}>
                      {view === null ? "…" : PHASE_LABEL[view.phase]}
                    </span>
                  </div>
                  <div className="meter" aria-hidden="true">
                    <span style={{ width: `${view?.percent ?? 0}%` }} />
                  </div>
                  <dl>
                    <div>
                      <dt>Scheduled</dt>
                      <dd>{view === null ? "…" : `${formatLovelace(view.total)} ADA`}</dd>
                    </div>
                    <div>
                      <dt>Vested</dt>
                      <dd>{view === null ? "…" : `${formatLovelace(view.vested)} ADA`}</dd>
                    </div>
                    <div>
                      <dt>Claimable</dt>
                      <dd>{view === null ? "…" : `${formatLovelace(view.claimable)} ADA`}</dd>
                    </div>
                    <div>
                      <dt>In the UTxO</dt>
                      <dd>{formatLovelace(position.lovelace)} ADA</dd>
                    </div>
                  </dl>
                  <p className="hint">
                    {mineBeneficiary ? "You are the beneficiary. " : `Beneficiary ${shortText(position.datum.beneficiary.hash, 6, 4)}. `}
                    {mineLocker ? "You are the locker. " : `Locker ${shortText(position.datum.locker.hash, 6, 4)}. `}
                    {formatTime(position.datum.startTime)} → {formatTime(position.datum.endTime)}, recovery{" "}
                    {formatTime(position.datum.recoveryTime)}.
                  </p>
                  <div className="actions">
                    <button
                      type="button"
                      disabled={!mineBeneficiary || !claimableNow || !networkOk || busy !== null}
                      onClick={() => void onClaim(position)}
                    >
                      {busy === `claim:${key}` ? "Waiting for the wallet…" : "Claim vested"}
                    </button>
                    <button
                      type="button"
                      disabled={!mineLocker || !canCancel || !networkOk || busy !== null}
                      onClick={() => void onCancel(position)}
                    >
                      {busy === `cancel:${key}` ? "Waiting for the wallet…" : "Cancel"}
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <footer>
        The vesting validator and its transaction parts are ContractsLibrary, used as-is.
        This interface, and the transactions it submits, are StreamVault.
      </footer>
    </div>
  );
}

function contractFor(
  provider: NonNullable<ReturnType<typeof createProvider>>,
  session: Session,
  network: NetworkChoice,
): VestingContract {
  return new VestingContract({
    provider,
    network: network.name,
    wallet: session.api,
    networkId: network.networkId,
  });
}
