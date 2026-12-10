/**
 * Decode an RFC 4648 base32 secret, as authenticator apps display them. Case, spaces and `=` padding
 * are ignored, because people copy secrets in all three forms. Anything else throws: a secret that
 * cannot be decoded would make every login fail, and the server should say so when it starts.
 */
export declare function decodeBase32(secret: string): Buffer;
/** The six-digit code for one time step. */
export declare function totpCode(key: Buffer, step: number): string;
/**
 * The time step a code belongs to, or undefined if it matches none. The previous and the next step
 * are accepted too, because a phone's clock drifts. All three are compared, in constant time, every
 * time.
 */
export declare function matchTotp(key: Buffer, code: string, nowMs: number): number | undefined;
