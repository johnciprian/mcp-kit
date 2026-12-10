/**
 * Code mode: two tools in place of many. `<prefix>_search` finds what the server can tell, and
 * `<prefix>_execute` runs a short script a model wrote against it, so that ten look-ups and the
 * work on their answers cost one call and return only what was asked for.
 *
 * This is a pattern on top of MCP, not part of it (Cloudflare's "code mode" is the best known use).
 * To a client these are two ordinary tools, so every client can use them.
 *
 * A server gives the functions a script may call. They should only read: a script is not shown to
 * the person before it runs, so anything that changes something stays a named tool of its own,
 * which a client can ask about each time.
 */
import { z } from "zod";
import { tool, type ToolClass, type ToolDefinition } from "../tools.js";
import { DEFAULT_LIMITS, type SandboxLimits } from "./protocol.js";
import type { Sandbox, SandboxApi, SandboxRun } from "./sandbox.js";

/** One thing a script can ask for, as the search finds and shows it. */
export interface CatalogEntry {
  /** What a script writes, such as `GET /runs`. */
  name: string;
  /** One line on what it gives. */
  summary: string;
  /** Everything a script needs to use it: parameters, the shape of the answer, an example. */
  detail?: string;
}

export interface CodeModeOptions {
  /** The tools' names start with it: `factory` gives `factory_search` and `factory_execute`. */
  prefix: string;
  /** What the server is, for the tools' descriptions: "the AI Factory". */
  subject: string;
  /** The functions a script may call. */
  api: SandboxApi;
  /** How a script uses them, in a few lines with one example. Part of the execute tool's description. */
  usage: string;
  catalog: readonly CatalogEntry[];
  sandbox: Sandbox;
  limits?: Partial<SandboxLimits>;
  /** `read` unless a function in `api` changes something, which it should not. */
  class?: ToolClass;
  /** Told about every script that ran, with its calls. Not the script's result. */
  log?: (run: SandboxRun & { script: string }) => void;
}

/** The entries that fit a query best: every word of the query counts where it is found, the name most. */
export function searchCatalog(catalog: readonly CatalogEntry[], query: string, limit: number): CatalogEntry[] {
  const words = query.toLowerCase().split(/[^a-z0-9/:_-]+/).filter((word) => word.length > 1);
  if (words.length === 0) return catalog.slice(0, limit);
  return catalog
    .map((entry, index) => {
      const name = entry.name.toLowerCase();
      const summary = entry.summary.toLowerCase();
      const detail = (entry.detail ?? "").toLowerCase();
      const score = words.reduce(
        (sum, word) => sum + (name.includes(word) ? 5 : 0) + (summary.includes(word) ? 2 : 0) + (detail.includes(word) ? 1 : 0),
        0,
      );
      return { entry, score, index };
    })
    .filter((scored) => scored.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, limit)
    .map((scored) => scored.entry);
}

export function codeModeTools(options: CodeModeOptions): ToolDefinition[] {
  const limits: SandboxLimits = { ...DEFAULT_LIMITS, ...options.limits };
  return [
    tool({
      name: `${options.prefix}_search`,
      title: `Search ${options.subject}`,
      class: "read",
      description: `Find what ${options.subject} can tell you, before writing a script for ${options.prefix}_execute. Give a few words for what you are after. Each result has a name to use in a script, one line on what it gives, and its details. An empty query lists everything by name.`,
      input: z.object({
        query: z.string().max(200).describe("A few words for what you are looking for. Empty lists everything."),
        limit: z.number().int().min(1).max(25).optional().describe("How many results, 8 without it."),
      }),
      run: async ({ query, limit }) => {
        if (query.trim() === "") return { everything: options.catalog.map((entry) => ({ name: entry.name, summary: entry.summary })) };
        const found = searchCatalog(options.catalog, query, limit ?? 8);
        return found.length > 0
          ? { results: found }
          : { results: [], hint: "Nothing fits those words. Try others, or an empty query for the whole list." };
      },
    }),
    tool({
      name: `${options.prefix}_execute`,
      title: `Run a script against ${options.subject}`,
      class: options.class ?? "read",
      description: `Run a short JavaScript script against ${options.subject} and get back what it returns. Use it when an answer needs several look-ups or work on what they give: filter, count and join in the script, and return only what you need.

${options.usage}

The script is the body of an async function: use await, and return the answer as plain data. console.log lines come back too. It has no network, no files and no modules. Limits: ${Math.round(limits.timeoutMs / 1000)} seconds, ${limits.maxCalls} calls, a result of at most ${Math.round(limits.maxResultBytes / 1024)} KB. Find names and details with ${options.prefix}_search first.`,
      input: z.object({
        script: z.string().min(1).max(20_000).describe("The body of an async function. Return the answer."),
      }),
      run: async ({ script }) => {
        const run = await options.sandbox.run(script, options.api, limits);
        options.log?.({ ...run, script });
        if (!run.ok) {
          // An error a model can act on: what failed, what the script had done until then, what it wrote.
          throw new Error(
            [
              `The script failed: ${run.error}`,
              run.calls.length > 0 ? `Calls it made: ${run.calls.map((call) => `${call.call}${call.ok ? "" : " (failed)"}`).join("; ")}` : "",
              run.logs.length > 0 ? `What it logged:\n${run.logs.join("\n")}` : "",
            ]
              .filter(Boolean)
              .join("\n"),
          );
        }
        return { result: run.result, ...(run.logs.length > 0 ? { logs: run.logs } : {}), calls: run.calls.length };
      },
    }),
  ];
}
