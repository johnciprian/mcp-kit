/**
 * The sandbox's process. It is started by the server's process for one script, runs it in QuickJS
 * (quickjs-ng, compiled to WebAssembly), and ends.
 *
 * This process holds nothing worth having: it is started with an empty environment, so no key and
 * no token is in it, and where the runtime supports it, without permission to read files, open
 * connections or start programs. The script inside the engine has no `fetch`, no `require`, no
 * `process` and no file: the only way out is the functions named in `api`, and each call to one
 * is a message to the parent, which decides whether to carry it out. So there are two walls: the
 * engine, and a process with nothing in it.
 */
import variantModule from "@jitl/quickjs-ng-wasmfile-release-sync";
import { newQuickJSWASMModuleFromVariant, type QuickJSContext, type QuickJSDeferredPromise, type QuickJSHandle, type QuickJSSyncVariant } from "quickjs-emscripten-core";
import type { FromSandbox, ToSandbox } from "./protocol.js";

const send = (message: FromSandbox): void => {
  process.send?.(message);
};

/**
 * A host value as a value inside the engine. Through JSON: nothing but data crosses. Parsed by the
 * engine's own JSON.parse and not as source text, where a key named `__proto__` would set an object's
 * prototype instead of being data.
 */
function toHandle(context: QuickJSContext, value: unknown): QuickJSHandle {
  const text = JSON.stringify(value);
  if (text === undefined) return context.undefined;
  const parsed = context.evalCode(`JSON.parse(${JSON.stringify(text)})`);
  if (parsed.error) {
    parsed.error.dispose();
    return context.undefined;
  }
  return parsed.value;
}

async function run(message: Extract<ToSandbox, { type: "run" }>): Promise<void> {
  const QuickJS = await newQuickJSWASMModuleFromVariant((variantModule as unknown as { default?: QuickJSSyncVariant }).default ?? (variantModule as unknown as QuickJSSyncVariant));
  const runtime = QuickJS.newRuntime();
  runtime.setMemoryLimit(message.limits.memoryBytes);
  runtime.setMaxStackSize(1024 * 1024);
  const deadline = Date.now() + message.limits.timeoutMs;
  // Asked regularly while the engine runs: a script in an endless loop is stopped here. The parent
  // also ends this whole process when the time is up, in case the engine itself is stuck.
  runtime.setInterruptHandler(() => Date.now() > deadline);
  const context = runtime.newContext();
  const logs: string[] = [];
  const pending = new Map<number, QuickJSDeferredPromise>();
  let nextId = 1;

  const log = context.newFunction("log", (...args) => {
    const line = args.map((arg) => {
      const value = context.dump(arg);
      return typeof value === "string" ? value : JSON.stringify(value);
    });
    if (logs.length < 200) logs.push(line.join(" ").slice(0, 2000));
  });
  const consoleObject = context.newObject();
  for (const name of ["log", "info", "warn", "error"]) context.setProp(consoleObject, name, log);
  context.setProp(context.global, "console", consoleObject);
  consoleObject.dispose();
  log.dispose();

  // The one door: __call(namespace, name, argsAsJson) gives a promise the parent settles.
  const call = context.newFunction("__call", (namespace, name, args) => {
    const id = nextId++;
    const deferred = context.newPromise();
    pending.set(id, deferred);
    deferred.settled.then(() => runtime.executePendingJobs());
    let parsed: unknown[] = [];
    try {
      const given: unknown = JSON.parse(context.getString(args));
      if (Array.isArray(given)) parsed = given;
    } catch {
      // A script that passes what is not data calls with nothing.
    }
    send({ type: "call", id, namespace: context.getString(namespace), name: context.getString(name), args: parsed });
    return deferred.handle;
  });
  context.setProp(context.global, "__call", call);
  call.dispose();

  // The door is taken off the globals once the namespaces hold it: a script calls `factory.get(...)`,
  // and has no `__call` to send the parent anything else with.
  const namespaces = `(() => {
const __call = globalThis.__call;
delete globalThis.__call;
${Object.entries(message.api)
  .map(
    ([namespace, names]) =>
      `globalThis[${JSON.stringify(namespace)}] = Object.freeze({${names
        .map((name) => `${JSON.stringify(name)}: (...args) => __call(${JSON.stringify(namespace)}, ${JSON.stringify(name)}, JSON.stringify(args))`)
        .join(",")}});`,
  )
  .join("\n")}
})()`;
  const prelude = context.evalCode(namespaces, "prelude.js");
  if (prelude.error) {
    prelude.error.dispose();
    send({ type: "done", ok: false, error: "The sandbox could not be prepared", logs });
    return;
  }
  prelude.value.dispose();

  process.on("message", (answer: ToSandbox) => {
    if (answer.type !== "answer") return;
    const deferred = pending.get(answer.id);
    if (!deferred) return;
    pending.delete(answer.id);
    if (answer.ok) {
      const handle = toHandle(context, answer.value);
      deferred.resolve(handle);
      handle.dispose();
    } else {
      const handle = context.newError(answer.error);
      deferred.reject(handle);
      handle.dispose();
    }
  });

  // The script is the body of an async function: `await` works, and what it returns is the answer.
  const started = context.evalCode(`(async () => {\n${message.script}\n})()`, "script.js");
  if (started.error) {
    const error = context.dump(started.error) as { message?: string; name?: string };
    started.error.dispose();
    send({
      type: "done",
      ok: false,
      error: Date.now() > deadline ? "The script ran out of time" : `${error?.name ?? "Error"}: ${error?.message ?? String(error)}`,
      logs,
    });
    return;
  }
  // The engine runs a promise's reactions only when told to, so it is told after the result is asked
  // for here, and again each time the parent answers a call (above).
  const outcome = context.resolvePromise(started.value);
  runtime.executePendingJobs();
  const settled = await outcome;
  started.value.dispose();
  if (settled.error) {
    const error = context.dump(settled.error) as { message?: string; name?: string } | string;
    settled.error.dispose();
    const text = typeof error === "string" ? error : `${error?.name ?? "Error"}: ${error?.message ?? JSON.stringify(error)}`;
    send({ type: "done", ok: false, error: Date.now() > deadline ? "The script ran out of time" : text, logs });
    return;
  }
  const result: unknown = context.dump(settled.value);
  settled.value.dispose();
  const size = (JSON.stringify(result) ?? "").length;
  if (size > message.limits.maxResultBytes) {
    send({
      type: "done",
      ok: false,
      error: `The script's result is ${size} bytes, over the limit of ${message.limits.maxResultBytes}. Return less: pick the fields you need, or count instead of listing.`,
      logs,
    });
    return;
  }
  send({ type: "done", ok: true, result: result === undefined ? null : result, logs });
}

process.once("message", (message: ToSandbox) => {
  if (message.type !== "run") return;
  run(message)
    .catch((error: unknown) => send({ type: "done", ok: false, error: error instanceof Error ? error.message : String(error), logs: [] }))
    .finally(() => setTimeout(() => process.exit(0), 10));
});
