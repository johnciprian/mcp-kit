/** The second factor: six-digit codes from an authenticator app (RFC 6238 over RFC 4226). */
import { createHmac } from "node:crypto";
import { secretsMatch } from "./secrets.js";

/** RFC 6238's default step, and what every authenticator app uses. */
const TOTP_STEP_MS = 30_000;

/**
 * Decode an RFC 4648 base32 secret, as authenticator apps display them. Case, spaces and `=` padding
 * are ignored, because people copy secrets in all three forms. Anything else throws: a secret that
 * cannot be decoded would make every login fail, and the server should say so when it starts.
 */
export function decodeBase32(secret: string): Buffer {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const clean = secret.replace(/[\s=]/g, "").toUpperCase();
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const char of clean) {
    const index = alphabet.indexOf(char);
    if (index === -1) throw new Error("The authenticator secret is not valid base32 (A-Z and 2-7)");
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  if (bytes.length === 0) throw new Error("The authenticator secret decodes to nothing");
  return Buffer.from(bytes);
}

/** The six-digit code for one time step. */
export function totpCode(key: Buffer, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac("sha1", key).update(counter).digest();
  const offset = (mac[mac.length - 1] ?? 0) & 0x0f;
  const binary = mac.readUInt32BE(offset) & 0x7fffffff;
  return String(binary % 1_000_000).padStart(6, "0");
}

/**
 * The time step a code belongs to, or undefined if it matches none. The previous and the next step
 * are accepted too, because a phone's clock drifts. All three are compared, in constant time, every
 * time.
 */
export function matchTotp(key: Buffer, code: string, nowMs: number): number | undefined {
  const current = Math.floor(nowMs / TOTP_STEP_MS);
  let matched: number | undefined;
  for (const step of [current - 1, current, current + 1]) {
    if (secretsMatch(code, totpCode(key, step))) matched = step;
  }
  return matched;
}
