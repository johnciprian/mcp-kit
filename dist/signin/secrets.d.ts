/** A secret's storage key. Only the hash is ever written, so a copy of the file replays nothing. */
export declare function hashSecret(value: string): string;
export declare function newSecret(): string;
export declare function nowSeconds(): number;
/**
 * Compare two secrets in constant time. Both are hashed first, so the comparison is always 32 bytes
 * against 32 bytes: `timingSafeEqual` throws on buffers of different length, and that throw would tell
 * a caller the length of the real secret.
 */
export declare function secretsMatch(presented: string, expected: string): boolean;
