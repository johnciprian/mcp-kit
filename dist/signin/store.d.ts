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
    addresses: Record<string, LockoutState & {
        seenAt: number;
    }>;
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
    secrets?: {
        salt: string;
        hash: string;
    };
    login: LoginState;
}
export declare class SignInStore {
    readonly path: string;
    readonly state: StoreState;
    private chain;
    private constructor();
    /** Read the file, or start empty if there is none yet. Nothing is created until the first write. */
    static open(path: string): Promise<SignInStore>;
    /** Persist the current state. Resolves once it is on disk. */
    save(): Promise<void>;
    /** Drop what has expired, so the file does not grow forever. */
    private prune;
}
