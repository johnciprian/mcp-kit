/**
 * Running a script a model wrote, from the server's side.
 *
 * `Sandbox` is the interface, so the engine can be replaced without touching a server. The one
 * implementation, `ProcessSandbox`, starts the sandbox's process for each script and ends it after.
 * A call the script makes arrives here as a message; this side, which holds the server's key, decides
 * whether to carry it out, counts it, and logs it.
 */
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

export interface ProcessSandboxOptions {
  /** The file the sandbox's process runs. Without it, the one beside this file. */
  entry?: string;
  /** Extra arguments for the runtime, before the file. Tests use it to load TypeScript. */
  execArgv?: string[];
  /** How many scripts may run at once, 4 without it. Each is a process with an engine of its own. */
  maxRunning?: number;
}

/** Whether what the child sent has the shape of one of its messages. The child runs a stranger's script, so it is not taken on trust. */
function isFromSandbox(message: unknown): message is FromSandbox {
  if (message === null || typeof message !== "object") return false;
  const one = message as Record<string, unknown>;
  if (one.type === "call")
    return typeof one.id === "number" && typeof one.namespace === "string" && typeof one.name === "string" && Array.isArray(one.args);
  if (one.type === "done")
    return Array.isArray(one.logs) && one.logs.every((line) => typeof line === "string") && (one.ok === true || (one.ok === false && typeof one.error === "string"));
  return false;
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
    const started = Date.now();
    const calls: SandboxRun["calls"] = [];
    // A script is a process and up to its limit of memory, so their number has one too.
    if (this.running >= this.maxRunning)
      return Promise.resolve({ ok: false, error: `${this.maxRunning} scripts are running already. Try again in a moment.`, logs: [], calls, milliseconds: 0 });
    this.running += 1;
    return new Promise((resolve) => {
      // An empty environment: whatever the server's process was given, a key above all, is not
      // handed down. The script could not read it anyway; this is the second wall.
      const child = fork(this.entry, [], {
        env: {},
        execArgv: this.execArgv,
        stdio: ["ignore", "ignore", "ignore", "ipc"],
        serialization: "json",
      });
      let over = false;
      const finish = (run: Omit<SandboxRun, "calls" | "milliseconds">) => {
        if (over) return;
        over = true;
        this.running -= 1;
        clearTimeout(timer);
        child.kill("SIGKILL");
        resolve({ ...run, calls, milliseconds: Date.now() - started });
      };
      // A little more than the script's own limit, so that the engine's own stop is what a script
      // normally meets, and this is what an engine that is stuck meets.
      const timer = setTimeout(() => finish({ ok: false, error: "The script ran out of time", logs: [] }), all.timeoutMs + 2000);
      const say = (message: ToSandbox) => {
        if (!over && child.connected) child.send(message);
      };
      // What the child sends is checked before it is used, and nothing in here may throw: an exception in
      // this handler would end the server's process, and with it every other request.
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
      child.on("message", (message: unknown) => {
        if (!isFromSandbox(message)) return finish({ ok: false, error: "The sandbox sent what is not a message, so the script was stopped", logs: [] });
        try {
          receive(message);
        } catch (error) {
          finish({ ok: false, error: `The script was stopped: ${error instanceof Error ? error.message : String(error)}`, logs: [] });
        }
      });
      child.on("error", (error) => finish({ ok: false, error: `The sandbox could not start: ${error.message}`, logs: [] }));
      child.on("exit", (code, signal) =>
        finish({ ok: false, error: `The sandbox ended before the script did (${signal ?? `code ${code}`}), usually because it ran out of memory`, logs: [] }),
      );
      say({
        type: "run",
        script,
        api: Object.fromEntries(Object.entries(api).map(([namespace, functions]) => [namespace, Object.keys(functions)])),
        limits: all,
      });
    });
  }
}
