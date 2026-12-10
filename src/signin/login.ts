/**
 * The login: a password and a code, and two lockouts.
 *
 * Every refusal looks the same. A wrong password, a wrong code, a replayed code and a locked-out
 * attempt get one answer, and both factors are checked on every attempt, so neither the answer nor
 * its timing says which factor was wrong. The server's log says.
 *
 * Two lockouts, because one was not enough. A single tally for the whole world lets anyone lock the
 * owner out with five wrong guesses, knowing nothing. So every wrong attempt counts against the
 * address it came from and locks only that address, and the tally that locks the door for everyone
 * counts only attempts that had the password right.
 */
import { secretsMatch } from "./secrets.js";
import type { LockoutState, LoginState, SignInStore } from "./store.js";
import { decodeBase32, matchTotp } from "./totp.js";

/** Wrong attempts allowed before a lockout. */
export const LOCKOUT_THRESHOLD = 5;
/** The first lockout's length. Each consecutive one doubles it, up to the cap. */
export const LOCKOUT_BASE_MS = 15 * 60_000;
export const LOCKOUT_MAX_MS = 24 * 60 * 60_000;
/** How many addresses are tallied at once. The keys are chosen by whoever attacks, so the table is bounded. */
export const MAX_TRACKED_ADDRESSES = 1000;

/**
 * What an address is tallied under: itself, or its /64 if it is IPv6. One IPv6 customer is routinely
 * handed a whole /64, so counting each address would give one machine as many tallies as it liked.
 */
export function addressKey(address: string | undefined): string {
  // It becomes a key in the store and a word in the log, so nothing that is not an address gets to be either.
  if (address === undefined || !/^[0-9a-fA-F:.]+$/.test(address)) return "unknown";
  if (!address.includes(":") || address.includes(".")) return address;
  const [head = "", tail = ""] = address.split("::");
  const left = head === "" ? [] : head.split(":");
  const right = tail === "" ? [] : tail.split(":");
  const groups = address.includes("::")
    ? [...left, ...new Array<string>(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right]
    : left;
  return `${groups.slice(0, 4).join(":").toLowerCase()}::/64`;
}

function strike(tally: LockoutState, at: number): void {
  tally.failures += 1;
  if (tally.failures >= LOCKOUT_THRESHOLD) {
    tally.lockouts += 1;
    tally.lockedUntil = at + Math.min(LOCKOUT_BASE_MS * 2 ** (tally.lockouts - 1), LOCKOUT_MAX_MS);
    tally.failures = 0;
  }
}

function pruneAddresses(login: LoginState, at: number): void {
  for (const [key, tally] of Object.entries(login.addresses)) {
    if (tally.lockedUntil <= at && at - tally.seenAt > LOCKOUT_MAX_MS) delete login.addresses[key];
  }
  const kept = Object.entries(login.addresses).sort((a, b) => a[1].seenAt - b[1].seenAt);
  for (const [key] of kept.slice(0, Math.max(0, kept.length - MAX_TRACKED_ADDRESSES))) delete login.addresses[key];
}

export interface LoginOptions {
  store: SignInStore;
  password: string;
  /** The base32 secret the authenticator app was set up with. */
  totpSecret: string;
  /** A clock, for tests that cross time steps and lockouts without waiting. */
  now?: () => number;
  /** Where a refusal is logged with its reason. Never the password or the code. */
  log?: (line: string) => void;
}

/** One attempt. Resolves to true when both factors were right and nothing is locked. */
export type Login = (attempt: { password: string; code: string; address: string | undefined }) => Promise<boolean>;

export function createLogin(options: LoginOptions): Login {
  const { store, password } = options;
  const key = decodeBase32(options.totpSecret);
  const now = options.now ?? Date.now;
  const log = options.log ?? ((line) => console.error(line));

  return async (attempt) => {
    const at = now();
    const login = store.state.login;
    // Both factors, every time, before looking at the lockout: the work done must not depend on which
    // answer was wrong, or on whether it mattered.
    const passwordOk = secretsMatch(attempt.password, password);
    const step = matchTotp(key, attempt.code.trim(), at);
    // A code that already let someone in is refused for the rest of its window. So is any code from an
    // earlier step, which only an observer could have.
    const codeOk = step !== undefined && step > login.lastTotpStep;
    const from = addressKey(attempt.address);
    const address = (login.addresses[from] ??= { failures: 0, lockouts: 0, lockedUntil: 0, seenAt: at });
    address.seenAt = at;
    const addressLocked = address.lockedUntil > at;
    const locked = addressLocked || login.lockedUntil > at;

    if (passwordOk && codeOk && !locked) {
      login.failures = 0;
      login.lockouts = 0;
      login.lastTotpStep = step;
      delete login.addresses[from];
      await store.save();
      return true;
    }

    if (!locked) {
      strike(address, at);
      // Only a caller who has the password can move the tally that locks out everyone.
      if (passwordOk) strike(login, at);
    }
    pruneAddresses(login, at);
    // On disk before the answer: a counter that lives in memory is a lockout an attacker resets by
    // getting the process restarted.
    await store.save();

    const reason = locked
      ? addressLocked
        ? "address locked out"
        : "locked out"
      : [!passwordOk && "wrong password", step === undefined && "wrong code", step !== undefined && !codeOk && "reused code"]
          .filter(Boolean)
          .join(", ");
    log(`login refused (${reason}) from ${from}`);
    return false;
  };
}
