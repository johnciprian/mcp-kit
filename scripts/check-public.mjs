#!/usr/bin/env node
// This repository is public. This looks through every tracked file for what must never be in one:
// a mail address, a home or disk path, the address of a real machine. It cannot see a name, so it
// is a net under a careful read of the diff, not in place of one. CI runs it.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const files = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" })
  .split("\0")
  .filter((file) => file && file !== "package-lock.json" && !/\.(png|ico|jpg|webp|wasm)$/i.test(file));

// What an example may use: the names and addresses set aside for documentation (RFC 2606, RFC 5737),
// this machine itself, and the addresses a commit made by a tool carries.
const allowedHost = /(^|\.)(example\.(com|org|net|dev)|test|invalid|localhost)$/i;
const allowedMail = /@(example\.(com|org|net)|users\.noreply\.github\.com|noreply\.github\.com)$/i;
const allowedIp = /^(127\.|0\.0\.0\.0$|192\.0\.2\.|198\.51\.100\.|203\.0\.113\.|255\.)/;

const rules = [
  { what: "a mail address", find: /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g, allowed: (hit) => allowedMail.test(hit) || /^git@/.test(hit) },
  { what: "a home or disk path", find: /(\/Users\/|\/home\/(?!node\b)|\/Volumes\/|[A-Z]:\\Users\\)[A-Za-z0-9._-]+/g, allowed: () => false },
  { what: "an IP address", find: /\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/g, allowed: (hit) => allowedIp.test(hit) },
  {
    what: "a real host name",
    find: /https?:\/\/([A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+)/g,
    // Where the code and the docs really point: standards, the SDK, the clients a connector signs in from.
    allowed: (hit) => {
      const host = hit.replace(/^https?:\/\//, "");
      return allowedHost.test(host) || /^(127\.0\.0\.1|0\.0\.0\.0)$/.test(host) || /(^|\.)(github\.com|githubusercontent\.com|claude\.ai|claude\.com|anthropic\.com|modelcontextprotocol\.io|ietf\.org|rfc-editor\.org|w3\.org|nodejs\.org|npmjs\.com|docker\.com|cloudflare\.com)$/i.test(host);
    },
  },
];

const found = [];
for (const file of files) {
  if (file === "scripts/check-public.mjs") continue;
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    continue;
  }
  text.split("\n").forEach((line, index) => {
    for (const rule of rules) {
      for (const hit of line.match(rule.find) ?? []) {
        if (!rule.allowed(hit)) found.push(`${file}:${index + 1}: ${rule.what}: ${hit}`);
      }
    }
  });
}

if (found.length > 0) {
  console.error("This repository is public, and these do not belong in it. Use example.com, 203.0.113.7 and the like:\n");
  for (const line of found) console.error(`  ${line}`);
  process.exit(1);
}
console.log(`Nothing personal found in ${files.length} files.`);
