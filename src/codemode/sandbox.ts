/**
 * Running a script a model wrote, from the server's side.
 *
 * `Sandbox` is the interface, so the engine can be replaced without touching a server. There are two:
 * `ProcessSandbox` starts the sandbox's process for each script, inside the server's own container, and
 * `RemoteSandbox` asks a sandbox server (`sandbox-server.ts`) in a container of its own to do that.
 * Either way a call the script makes arrives here as a message; this side, which holds the server's
 * key, decides whether to carry it out, counts it, and logs it.
 *
 * Use the second for a server that holds anything worth having. A process of the server's own user
 * can read the server's environment and its files whatever it was started with, so against a script
 * that got out of the engine only another container, with no key, no volume and no way out, is a wall.
 */
import { connect } from "node:net";
import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";
import { DEFAULT_LIMITS, type FromSandbox, type SandboxLimits, type ToSandbox } from "./protocol.js";

/** The functions a script may call, by namespace and name. Each gets data and returns data. */
export type SandboxApi = Record<string, Record<string, (...args: unknown[]) => Promise<unknown>>>;

export interface SandboxRun {
  ok: boolean;
  /** What the script returned, when it ended well. */
  result?: unknown;
  error?: string;
  /** What the script wrote with console.log. */
  logs: string[];
  /** Every call the script made, in order, with whether it was carried out. */
  calls: { call: string; ok: boolean }[];
  milliseconds: number;
}

export interface Sandbox {
  run(script: string, api: SandboxApi, limits?: Partial<SandboxLimits>): Promise<SandboxRun>;
}

/** How one script's other side is reached: a child of this process, or a connection to a sandbox server. */
interface Channel {
  send: (message: ToSandbox) => void;
  /** Ends the other side for good. Safe to call more than once. */
  end: () => void;
}

/**
 * One script, whatever carries its messages. `open` is given what to do with a message and with the
 * other side's end, and answers with the channel. Nothing in here may throw past it: an exception in
 * a handler of messages would end the server's process, and with it every other request.
 */
function converse(
  script: string,
  api: SandboxApi,
  all: SandboxLimits,
  open: (on: { message: (message: unknown) => void; ended: (why: string) => void }) => Channel,
  done: () => void,
): Promise<SandboxRun> {
  const started = Date.now();
  const calls: SandboxRun["calls"] = [];
  return new Promise((resolve) => {
    let over = false;
    let channel: Channel | undefined;
    const finish = (run: Omit<SandboxRun, "calls" | "milliseconds">) => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      channel?.end();
      done();
      resolve({ ...run, calls, milliseconds: Date.now() - started });
    };
    // A little more than the script's own limit, so that the engine's own stop is what a script
    // normally meets, and this is what an engine that is stuck meets.
    const timer = setTimeout(() => finish({ ok: false, error: "The script ran out of time", logs: [] }), all.timeoutMs + 3000);
    const say = (message: ToSandbox) => {
      if (!over) channel?.send(message);
    };
    const receive = (message: FromSandbox) => {
      if (message.type === "done") {
        finish(message.ok ? { ok: true, result: message.result, logs: message.logs } : { ok: false, error: message.error, logs: message.logs });
        return;
      }
      const label = `${message.namespace}.${message.name}(${message.args.map((arg) => JSON.stringify(arg)).join(", ")})`.slice(0, 500);
      const refuse = (error: string) => {
        calls.push({ call: label, ok: false });
        say({ type: "answer", id: message.id, ok: false, error });
      };
      if (calls.length >= all.maxCalls) return refuse(`A script may make ${all.maxCalls} calls, and this one has made them all`);
      // Only a function the server put in the table, looked up as its own property and nothing inherited.
      const namespace = Object.hasOwn(api, message.namespace) ? api[message.namespace] : undefined;
      const fn = namespace && Object.hasOwn(namespace, message.name) ? namespace[message.name] : undefined;
      if (!fn) return refuse(`There is no ${message.namespace}.${message.name}`);
      // Called inside a promise: a function that throws before it returns one, as a check of its
      // arguments does, is a refusal the script sees like any other.
      Promise.resolve()
        .then(() => fn(...message.args))
        .then(
          (value) => {
            calls.push({ call: label, ok: true });
            say({ type: "answer", id: message.id, ok: true, value: value === undefined ? null : value });
          },
          (error: unknown) => refuse(error instanceof Error ? error.message : String(error)),
        );
    };
    try {
      channel = open({
        // What the other side sends is checked before it is used: it runs a stranger's script.
        message: (message) => {
          if (!isFromSandbox(message)) return finish({ ok: false, error: "The sandbox sent what is not a message, so the script was stopped", logs: [] });
          try {
            receive(message);
          } catch (error) {
            finish({ ok: false, error: `The script was stopped: ${error instanceof Error ? error.message : String(error)}`, logs: [] });
          }
        },
        ended: (why) => finish({ ok: false, error: why, logs: [] }),
      });
    } catch (error) {
      return finish({ ok: false, error: `The sandbox could not start: ${error instanceof Error ? error.message : String(error)}`, logs: [] });
    }
    say({
      type: "run",
      script,
      api: Object.fromEntries(Object.entries(api).map(([namespace, functions]) => [namespace, Object.keys(functions)])),
      limits: all,
    });
  });
}

/** Whether what the other side sent has the shape of one of its messages. */
export function isFromSandbox(message: unknown): message is FromSandbox {
  if (message === null || typeof message !== "object") return false;
  const one = message as Record<string, unknown>;
  if (one.type === "call")
    return typeof one.id === "number" && typeof one.namespace === "string" && typeof one.name === "string" && Array.isArray(one.args);
  if (one.type === "done")
    return Array.isArray(one.logs) && one.logs.every((line) => typeof line === "string") && (one.ok === true || (one.ok === false && typeof one.error === "string"));
  return false;
}

export interface ProcessSandboxOptions {
  /** The file the sandbox's process runs. Without it, the one beside this file. */
  entry?: string;
  /** Extra arguments for the runtime, before the file. Tests use it to load TypeScript. */
  execArgv?: string[];
  /** How many scripts may run at once, 4 without it. Each is a process with an engine of its own. */
  maxRunning?: number;
}

export class ProcessSandbox implements Sandbox {
  private readonly entry: string;
  private readonly execArgv: string[];
  private readonly maxRunning: number;
  private running = 0;

  constructor(options: ProcessSandboxOptions = {}) {
    this.entry = options.entry ?? fileURLToPath(new URL("./sandbox-process.js", import.meta.url));
    this.execArgv = options.execArgv ?? [];
    this.maxRunning = options.maxRunning ?? 4;
  }

  run(script: string, api: SandboxApi, limits: Partial<SandboxLimits> = {}): Promise<SandboxRun> {
    const all: SandboxLimits = { ...DEFAULT_LIMITS, ...limits };
    // A script is a process and up to its limit of memory, so their number has one too.
    if (this.running >= this.maxRunning)
      return Promise.resolve({ ok: false, error: `${this.maxRunning} scripts are running already. Try again in a moment.`, logs: [], calls: [], milliseconds: 0 });
    this.running += 1;
    return converse(
      script,
      api,
      all,
      (on) => {
        // An empty environment: whatever this process was given, a key above all, is not handed down.
        const child = fork(this.entry, [], {
          env: {},
          execArgv: this.execArgv,
          stdio: ["ignore", "ignore", "ignore", "ipc"],
          serialization: "json",
        });
        child.on("message", on.message);
        child.on("error", (error) => on.ended(`The sandbox could not start: ${error.message}`));
        child.on("exit", (code, signal) => on.ended(`The sandbox ended before the script did (${signal ?? `code ${code}`}), usually because it ran out of memory`));
        return {
          send: (message) => {
            if (child.connected) child.send(message);
          },
          end: () => child.kill("SIGKILL"),
        };
      },
      () => {
        this.running -= 1;
      },
    );
  }
}

/** The most one message between a server and its sandbox may be. An answer of the server's API is the largest. */
export const MAX_MESSAGE_BYTES = 32 * 1024 * 1024;

/**
 * Splits what a connection delivers into its messages, one line of JSON each. A line over the limit
 * or one that is not JSON ends the reading: `broken` is told, once.
 */
export function lineReader(message: (value: unknown) => void, broken: (why: string) => void): (chunk: string) => void {
  let kept = "";
  let stopped = false;
  return (chunk) => {
    if (stopped) return;
    kept += chunk;
    for (;;) {
      const end = kept.indexOf("\n");
      if (end === -1) break;
      const line = kept.slice(0, end);
      kept = kept.slice(end + 1);
      if (line === "") continue;
      let value: unknown;
      try {
        value = JSON.parse(line);
      } catch {
        stopped = true;
        return broken("a line that is not JSON");
      }
      message(value);
    }
    if (kept.length > MAX_MESSAGE_BYTES) {
      stopped = true;
      broken("a message over the limit");
    }
  };
}

export interface RemoteSandboxOptions {
  /** The sandbox server's name on the network the two containers share, such as `mcp-sandbox`. */
  host: string;
  /** 8031 without it. */
  port?: number;
}

/**
 * Runs a script in a sandbox server: another container, which holds no key and no file of the
 * server's and reaches nothing but this side. One connection per script, a line of JSON per message.
 * How many scripts run at once is the sandbox server's to say.
 */
export class RemoteSandbox implements Sandbox {
  private readonly host: string;
  private readonly port: number;

  constructor(options: RemoteSandboxOptions) {
    this.host = options.host;
    this.port = options.port ?? 8031;
  }

  run(script: string, api: SandboxApi, limits: Partial<SandboxLimits> = {}): Promise<SandboxRun> {
    const all: SandboxLimits = { ...DEFAULT_LIMITS, ...limits };
    return converse(
      script,
      api,
      all,
      (on) => {
        const socket = connect({ host: this.host, port: this.port });
        socket.setEncoding("utf8");
        socket.on("data", lineReader(on.message, (why) => on.ended(`The sandbox sent ${why}, so the script was stopped`)));
        socket.on("error", (error) => on.ended(`The sandbox does not answer (${error.message}). Try again in a minute.`));
        socket.on("close", () => on.ended("The sandbox ended before the script did, usually because it ran out of memory"));
        return {
          send: (message) => {
            if (!socket.destroyed) socket.write(`${JSON.stringify(message)}\n`);
          },
          end: () => socket.destroy(),
        };
      },
      () => undefined,
    );
  }
}
