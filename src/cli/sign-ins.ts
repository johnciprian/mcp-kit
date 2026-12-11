#!/usr/bin/env node
/**
 * The owner's program for a running server's sign-ins. Run it where the server runs, as the server's
 * user, such as `docker exec <container> node node_modules/@johnciprian/mcp-kit/dist/cli/sign-ins.js list`.
 *
 *   list        every sign-in: its id, the client, when it signed in, when it was last used, when it ends
 *   end <id>    ends one, named by its id or the first characters of it
 *   end-all     ends every one: each client signs in again
 *
 * The socket is the one the server was given as `adminSocket`: MCP_ADMIN_SOCKET, or --socket <path>.
 */
import { connect } from "node:net";

const args = process.argv.slice(2);
const at = args.indexOf("--socket");
const path = at === -1 ? process.env.MCP_ADMIN_SOCKET : args.splice(at, 2)[1];
const [command, id] = args;
const fail = (line: string): never => {
  console.error(line);
  process.exit(1);
};
if (!path) fail("Name the server's socket: MCP_ADMIN_SOCKET, or --socket <path>.");
if (command !== "list" && command !== "end-all" && !(command === "end" && id)) fail("Usage: sign-ins list | end <id> | end-all");

const when = (seconds: number) => new Date(seconds * 1000).toISOString().slice(0, 16).replace("T", " ");
const socket = connect(path as string);
let text = "";
socket.setEncoding("utf8");
socket.on("error", (error) => fail(`The server does not answer at ${path}: ${error.message}`));
socket.on("connect", () => socket.write(`${JSON.stringify({ command, id })}\n`));
socket.on("data", (chunk: string) => {
  text += chunk;
});
socket.on("end", () => {
  const answer = JSON.parse(text) as {
    error?: string;
    ended?: boolean | number;
    signIns?: { id: string; client: string; createdAt: number; lastUsedAt: number; endsAt: number; address?: string }[];
  };
  if (answer.error) fail(answer.error);
  if (answer.signIns) {
    if (answer.signIns.length === 0) console.log("Nobody is signed in.");
    for (const one of answer.signIns)
      console.log(`${one.id.slice(0, 8)}  ${JSON.stringify(one.client)}  signed in ${when(one.createdAt)} from ${one.address ?? "unknown"}, last used ${when(one.lastUsedAt)}, ends ${when(one.endsAt)} (UTC)`);
  } else if (command === "end") {
    if (answer.ended !== true) fail(`No one sign-in is named ${id}. See the list.`);
    console.log("Ended.");
  } else console.log(`Ended ${String(answer.ended)} sign-ins.`);
});
