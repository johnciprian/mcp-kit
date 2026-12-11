/**
 * Who is signed in: one JSON file, mode 0600, replaced atomically.
 *
 * Three rules, taken over from the iCloud Mail server this library started from:
 *
 *  - **Everything persists.** A restart that forgets a client or a token signs the phone out; a
 *    restart that forgets a revocation or a lockout is a security hole. Every change is on disk
 *    before the call that made it returns.
 *  - **The file is not a set of working credentials.** Codes and tokens are kept as SHA-256 hashes.
 *  - **Writes cannot land out of order.** They are chained, and each writes the state as it is when
 *    its turn comes, to a new temporary file that is then renamed over the real one.
 */
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { nowSeconds } from "./secrets.js";

/** A client as the store keeps it. Public clients only: none has a secret. */
export interface StoredClient {
  clientId: string;
  name?: string;
  redirectUris: string[];
  /** Seconds since the epoch. */
  issuedAt: number;
  /** True for a client whose id is the address of its metadata document (CIMD), not a registration. */
  fromDocument?: boolean;
}

export interface StoredCode {
  clientId: string;
  challenge: string;
  redirectUri: string;
  scopes: string[];
  resource?: string;
  /** The network address the login came from, kept for the list of sign-ins. */
  address?: string;
  /** Seconds since the epoch, like every other expiry here. */
  expiresAt: number;
}

export interface StoredToken {
  clientId: string;
  scopes: string[];
  resource?: string;
  expiresAt: number;
  /**
   * The sign-in this token descends from. An access token and its refresh token share one, as do the
   * tokens each refresh rotates into, so a revocation ends the whole sign-in.
   */
  grant: string;
}

/** One sign-in: what the owner sees in the list, and what its tokens' `grant` names. */
export interface StoredGrant {
  clientId: string;
  /** Seconds since the epoch. A sign-in ends a fixed time after this, however often it is refreshed. */
  createdAt: number;
  /** When a token of it was last accepted. Written with the next change, not with every request. */
  lastUsedAt: number;
  /** The network address the login came from. */
  address?: string;
}

/** A refresh token that was rotated away, remembered so that a second use is recognised. */
export interface SpentToken {
  grant: string;
  expiresAt: number;
}

/** A tally of wrong attempts and the lockout they add up to. */
export interface LockoutState {
  failures: number;
  /** How many lockouts in a row, which sets the next one's length. */
  lockouts: number;
  /** Epoch milliseconds before which every attempt is refused. 0 when not locked. */
  lockedUntil: number;
}

/**
 * The top-level tally locks the door for everybody, and counts only attempts that had the password
 * right. `addresses` holds one tally per network address, which counts every wrong attempt and locks
 * only that address.
 */
export interface LoginState extends LockoutState {
  /** The last TOTP time step that let someone in, so its code cannot be used again. */
  lastTotpStep: number;
  addresses: Record<string, LockoutState & { seenAt: number }>;
}

export interface StoreState {
  clients: Record<string, StoredClient>;
  /** Keyed by the SHA-256 of the code. */
  codes: Record<string, StoredCode>;
  /** Keyed by the SHA-256 of the token. */
  accessTokens: Record<string, StoredToken>;
  refreshTokens: Record<string, StoredToken>;
  spentRefreshTokens: Record<string, SpentToken>;
  /** Keyed by the grant's id. */
  grants: Record<string, StoredGrant>;
  /**
   * What the login's password and authenticator secret come to, salted and stretched, so that a server
   * started with new ones knows it and ends every sign-in the old ones let in. Not the secrets.
   */
  secrets?: { salt: string; hash: string };
  login: LoginState;
}

function emptyState(): StoreState {
  return {
    clients: {},
    codes: {},
    accessTokens: {},
    refreshTokens: {},
    spentRefreshTokens: {},
    grants: {},
    login: { failures: 0, lockouts: 0, lockedUntil: 0, lastTotpStep: 0, addresses: {} },
  };
}

export class SignInStore {
  private chain: Promise<void> = Promise.resolve();

  private constructor(
    readonly path: string,
    readonly state: StoreState,
  ) {}

  /** Read the file, or start empty if there is none yet. Nothing is created until the first write. */
  static async open(path: string): Promise<SignInStore> {
    let text: string;
    try {
      text = await readFile(path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return new SignInStore(path, emptyState());
      throw error;
    }
    // Merged over an empty state, so a file written before a section existed still loads.
    const parsed = JSON.parse(text) as Partial<StoreState>;
    return new SignInStore(path, { ...emptyState(), ...parsed, login: { ...emptyState().login, ...parsed.login } });
  }

  /** Persist the current state. Resolves once it is on disk. */
  save(): Promise<void> {
    const write = async (): Promise<void> => {
      this.prune();
      await mkdir(dirname(this.path), { recursive: true, mode: 0o700 });
      const temporary = `${this.path}.${randomUUID()}.tmp`;
      // `wx`: it cannot be an existing file, or a symlink someone planted.
      await writeFile(temporary, JSON.stringify(this.state), { flag: "wx", mode: 0o600 });
      await rename(temporary, this.path);
    };
    const next = this.chain.then(write);
    // A failed write must not poison every later one, but must reach the caller whose change it lost.
    this.chain = next.catch(() => undefined);
    return next;
  }

  /** Drop what has expired, so the file does not grow forever. */
  private prune(): void {
    const now = nowSeconds();
    const tables: Record<string, { expiresAt: number }>[] = [
      this.state.codes,
      this.state.accessTokens,
      this.state.refreshTokens,
      this.state.spentRefreshTokens,
    ];
    for (const table of tables) {
      for (const [key, entry] of Object.entries(table)) {
        if (entry.expiresAt <= now) delete table[key];
      }
    }
  }
}
