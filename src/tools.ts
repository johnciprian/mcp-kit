/**
 * One table of a server's tools, each classed `read` or `write`.
 *
 * The class is the whole permission model: a server that runs read-only does not register its write
 * tools at all, so there is nothing to refuse at call time, and a client shows the two classes apart
 * (their annotations), so a person can let reads through and be asked for each write. A test of a
 * server should assert that every tool it has is in the table: `toolClasses(table)` gives the map.
 */
import type { AuthInfo, CallToolResult, McpServer } from "@modelcontextprotocol/server";
import type { z } from "zod";

export type ToolClass = "read" | "write";

export interface ToolContext {
  /** Who is signed in for this call. Absent only when the server runs without a sign-in, as in a test. */
  auth?: AuthInfo;
}

export interface ToolDefinition<Input extends z.ZodObject = z.ZodObject> {
  name: string;
  title: string;
  /** What a model reads to decide whether to call it. Say what it does, what it needs and what it returns. */
  description: string;
  class: ToolClass;
  /** For a write: true when it cannot be undone, such as stopping a run. Shown to the person who is asked. */
  destructive?: boolean;
  /** For a write: true when calling it twice with the same input does what calling it once does. */
  idempotent?: boolean;
  input: Input;
  run: (input: z.infer<Input>, context: ToolContext) => Promise<unknown>;
}

/** Keeps a tool's input type through the table. */
export function tool<Input extends z.ZodObject>(definition: ToolDefinition<Input>): ToolDefinition {
  return definition as unknown as ToolDefinition;
}

export function toolClasses(table: readonly ToolDefinition[]): Record<string, ToolClass> {
  return Object.fromEntries(table.map((one) => [one.name, one.class]));
}

/** Marks an answer that is already content blocks. A symbol, so that no data a tool passes on can carry it. */
const READY = Symbol("content blocks");

/** An answer that is more than text, such as a picture a model looks at: see `toolContent`. */
export interface ToolContent {
  [READY]: true;
  content: CallToolResult["content"];
}

/**
 * For a tool whose answer is not only text: a picture as an `image` block, with the text that goes
 * with it. `run` returns this in place of data, and the blocks go to the client as they are.
 */
export function toolContent(content: CallToolResult["content"]): ToolContent {
  return { [READY]: true, content };
}

/** What a tool's answer becomes on the wire: text a model reads, and the same as structured content when it is an object. */
export function toolResult(value: unknown): CallToolResult {
  if (value !== null && typeof value === "object" && (value as Partial<ToolContent>)[READY] === true)
    return { content: (value as ToolContent).content };
  if (typeof value === "string") return { content: [{ type: "text", text: value }] };
  const text = JSON.stringify(value, null, 2) ?? "null";
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? { content: [{ type: "text", text }], structuredContent: value as Record<string, unknown> }
    : { content: [{ type: "text", text }] };
}

/** A failure a model can act on: what went wrong, in words, marked as an error. */
export function toolError(error: unknown): CallToolResult {
  return { content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }], isError: true };
}

/**
 * Registers a table's tools on a server. With `readOnly`, the write tools are left out. Returns the
 * names that were registered.
 */
export function registerTools(
  server: McpServer,
  table: readonly ToolDefinition[],
  options: { readOnly: boolean; context: ToolContext },
): string[] {
  const names = new Set<string>();
  for (const one of table) {
    if (names.has(one.name)) throw new Error(`Two tools are named "${one.name}"`);
    names.add(one.name);
    if (options.readOnly && one.class === "write") continue;
    server.registerTool(
      one.name,
      {
        title: one.title,
        description: one.description,
        inputSchema: one.input,
        annotations: {
          title: one.title,
          readOnlyHint: one.class === "read",
          destructiveHint: one.class === "write" && one.destructive === true,
          idempotentHint: one.class === "read" || one.idempotent === true,
          // Every tool reaches a system outside the conversation.
          openWorldHint: true,
        },
      },
      async (input: unknown) => {
        try {
          return toolResult(await one.run(input as never, options.context));
        } catch (error) {
          return toolError(error);
        }
      },
    );
  }
  return table.filter((one) => !(options.readOnly && one.class === "write")).map((one) => one.name);
}
