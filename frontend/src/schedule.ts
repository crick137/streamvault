// Display helpers for the lock form. The vesting function itself stays in
// ContractsLibrary (`vestedQuantity`); this file only parses what the form types.

export const LOVELACE_PER_ADA = 1_000_000n;

/** Smallest lock the form accepts. The library's min-UTxO floor is 1.5 ADA. */
export const MIN_LOCK_LOVELACE = 2_000_000n;

/** Whole ADA or up to 6 decimal places. Zero and junk are rejected. */
export function parseAda(input: string): bigint | null {
  const trimmed = input.trim();
  if (!/^\d+(\.\d{1,6})?$/.test(trimmed)) return null;
  const [whole, frac = ""] = trimmed.split(".");
  const lovelace = BigInt(whole) * LOVELACE_PER_ADA + BigInt((frac + "000000").slice(0, 6));
  return lovelace > 0n ? lovelace : null;
}

export function formatLovelace(value: bigint): string {
  const sign = value < 0n ? "-" : "";
  const abs = value < 0n ? -value : value;
  const whole = abs / LOVELACE_PER_ADA;
  const frac = (abs % LOVELACE_PER_ADA).toString().padStart(6, "0").replace(/0+$/, "");
  return frac.length > 0 ? `${sign}${whole}.${frac}` : `${sign}${whole}`;
}

/** `start < end < recovery`, POSIX milliseconds. */
export function scheduleError(start: number, end: number, recovery: number): string | null {
  if (![start, end, recovery].every((time) => Number.isSafeInteger(time))) {
    return "Start, end and recovery must be real times.";
  }
  if (!(start < end && end < recovery)) {
    return "The schedule must move forward: start, then end, then recovery.";
  }
  return null;
}

export function toLocalInput(ms: number): string {
  const date = new Date(ms);
  const pad = (part: number) => String(part).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function fromLocalInput(value: string): number | null {
  if (value.trim() === "") return null;
  const ms = new Date(value).getTime();
  return Number.isNaN(ms) ? null : ms;
}

export function formatTime(ms: number): string {
  return new Date(ms).toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function shortText(value: string, lead = 10, tail = 6): string {
  if (value.length <= lead + tail + 1) return value;
  return `${value.slice(0, lead)}…${value.slice(-tail)}`;
}

export function messageOf(error: unknown): string {
  if (error instanceof Error && error.message.trim() !== "") return error.message;
  return "Something went wrong.";
}
