import type { SignInStore } from "./store.js";
/** Wrong attempts allowed before a lockout. */
export declare const LOCKOUT_THRESHOLD = 5;
/** The first lockout's length. Each consecutive one doubles it, up to the cap. */
export declare const LOCKOUT_BASE_MS: number;
export declare const LOCKOUT_MAX_MS: number;
/** How many addresses are tallied at once. The keys are chosen by whoever attacks, so the table is bounded. */
export declare const MAX_TRACKED_ADDRESSES = 1000;
/**
 * What an address is tallied under: itself, or its /64 if it is IPv6. One IPv6 customer is routinely
 * handed a whole /64, so counting each address would give one machine as many tallies as it liked.
 */
export declare function addressKey(address: string | undefined): string;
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
export type Login = (attempt: {
    password: string;
    code: string;
    address: string | undefined;
}) => Promise<boolean>;
export declare function createLogin(options: LoginOptions): Login;
