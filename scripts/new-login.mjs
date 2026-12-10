#!/usr/bin/env node
// Makes the two secrets a server's login needs, and prints them once. Run it yourself, in your own
// terminal: `node scripts/new-login.mjs "AI Factory"`. Put both lines in the server's secrets file,
// add the authenticator line to your authenticator app, and save both in your password manager.
// Nothing is written anywhere by this script.
import { randomBytes } from "node:crypto";

const title = process.argv[2] ?? "MCP server";
const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const secret = Array.from(randomBytes(32), (byte) => alphabet[byte % 32]).join("");
const password = randomBytes(24).toString("base64url");
console.log(`MCP_AUTH_PASSWORD=${password}`);
console.log(`MCP_AUTH_TOTP_SECRET=${secret}`);
console.log("");
console.log("For your authenticator app, as a setup key or as this address:");
console.log(`otpauth://totp/${encodeURIComponent(title)}?secret=${secret}&issuer=${encodeURIComponent(title)}`);
