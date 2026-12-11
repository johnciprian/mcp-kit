#!/usr/bin/env node
/**
 * The sandbox server: the program of a container whose only work is to run scripts for an MCP server
 * (`RemoteSandbox`). It holds nothing: no key, no token, no file of the server's. Give its container
 * no secret, no volume, a network it shares with the MCP server alone and that leads nowhere else
 * (`internal: true` in compose), a read-only file system, no capability, and limits of memory and
 * processes. Then a script that got out of the engine is in a room with nothing in it and no door.
 *
 * One connection is one script. Each runs in a process of its own, as in `ProcessSandbox`, so one
 * script's memory is not another's. Messages are lines of JSON: the first is the script (`run`), and
 * after it the calls go one way and their answers the other.
 *
 *   SANDBOX_PORT          8031 without it
 *   SANDBOX_MAX_RUNNING   how many scripts at once, 4 without it; one more is told to try again
 */
import { fork } from "node:child_process";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import type { FromSandbox, ToSandbox } from "./protocol.js";
import { lineReader } from "./sandbox.js";

const port = Number(process.env.SANDBOX_PORT ?? 8031);
const maxRunning = Number(process.env.SANDBOX_MAX_RUNNING ?? 4);
const entry = process.env.SANDBOX_ENTRY ?? fileURLToPath(new URL("./sandbox-process.js", import.meta.url));
const execArgv = process.env.SANDBOX_EXEC_ARGV ? process.env.SANDBOX_EXEC_ARGV.split(" ") : [];
const log = (line: string) => console.log(`${new Date().toISOString()} ${line}`);
let running = 0;

const server = createServer((socket) => {
  socket.setEncoding("utf8");
  const say = (message: FromSandbox | { type: "pong" }) => {
    if (!socket.destroyed) socket.write(`${JSON.stringify(message)}\n`);
  };
  let child: ReturnType<typeof fork> | undefined;
  let counted = false;
  const over = () => {
    if (counted) {
      counted = false;
      running -= 1;
    }
    child?.kill("SIGKILL");
    if (!socket.destroyed) socket.destroy();
  };
  socket.on("error", over);
  socket.on("close", over);
  socket.on(
    "data",
    lineReader(
      (value) => {
        const message = value as { type?: unknown; script?: unknown; limits?: unknown };
        // Whether it is up, for whoever starts the container.
        if (message.type === "ping") return say({ type: "pong" });
        if (child) {
          if (message.type === "answer" && child.connected) child.send(message as ToSandbox);
          return;
        }
        if (message.type !== "run" || typeof message.script !== "string" || typeof message.limits !== "object" || message.limits === null) return over();
        if (running >= maxRunning) {
          say({ type: "done", ok: false, error: `${maxRunning} scripts are running already. Try again in a moment.`, logs: [] });
          return socket.end();
        }
        running += 1;
        counted = true;
        // An empty environment here too, though this one's has nothing in it.
        child = fork(entry, [], { env: {}, execArgv, stdio: ["ignore", "ignore", "ignore", "ipc"], serialization: "json" });
        child.on("message", (from: FromSandbox) => {
          say(from);
          if (from.type === "done") socket.end();
        });
        child.on("error", over);
        child.on("exit", over);
        // The parent's own stop comes a little later than this one, and the engine's a little earlier.
        const limit = Math.min(Number((message.limits as { timeoutMs?: unknown }).timeoutMs) || 30_000, 300_000);
        const timer = setTimeout(over, limit + 2000);
        socket.on("close", () => clearTimeout(timer));
        child.send(message as unknown as ToSandbox);
      },
      over,
    ),
  );
});
server.listen(port, "0.0.0.0", () => log(`sandbox server ready on ${port}, at most ${maxRunning} scripts at once`));
