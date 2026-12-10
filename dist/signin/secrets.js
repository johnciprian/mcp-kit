/** Small pieces every part of the sign-in uses: hashing, comparing and making secrets. */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
/** A secret's storage key. Only the hash is ever written, so a copy of the file replays nothing. */
export function hashSecret(value) {
    return createHash("sha256").update(value, "utf8").digest("hex");
}
export function newSecret() {
    return randomBytes(32).toString("base64url");
}
export function nowSeconds() {
    return Math.floor(Date.now() / 1000);
}
/**
 * Compare two secrets in constant time. Both are hashed first, so the comparison is always 32 bytes
 * against 32 bytes: `timingSafeEqual` throws on buffers of different length, and that throw would tell
 * a caller the length of the real secret.
 */
export function secretsMatch(presented, expected) {
    const digest = (value) => createHash("sha256").update(value, "utf8").digest();
    return timingSafeEqual(digest(presented), digest(expected));
}
