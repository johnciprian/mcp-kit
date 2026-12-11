/** Keeps a tool's input type through the table. */
export function tool(definition) {
    return definition;
}
export function toolClasses(table) {
    return Object.fromEntries(table.map((one) => [one.name, one.class]));
}
/** Marks an answer that is already content blocks. A symbol, so that no data a tool passes on can carry it. */
const READY = Symbol("content blocks");
/**
 * For a tool whose answer is not only text: a picture as an `image` block, with the text that goes
 * with it. `run` returns this in place of data, and the blocks go to the client as they are.
 */
export function toolContent(content) {
    return { [READY]: true, content };
}
/** What a tool's answer becomes on the wire: text a model reads, and the same as structured content when it is an object. */
export function toolResult(value) {
    if (value !== null && typeof value === "object" && value[READY] === true)
        return { content: value.content };
    if (typeof value === "string")
        return { content: [{ type: "text", text: value }] };
    const text = JSON.stringify(value, null, 2) ?? "null";
    return value !== null && typeof value === "object" && !Array.isArray(value)
        ? { content: [{ type: "text", text }], structuredContent: value }
        : { content: [{ type: "text", text }] };
}
/** A failure a model can act on: what went wrong, in words, marked as an error. */
export function toolError(error) {
    return { content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }], isError: true };
}
/**
 * Registers a table's tools on a server. With `readOnly`, the write tools are left out. Returns the
 * names that were registered.
 */
export function registerTools(server, table, options) {
    const names = new Set();
    for (const one of table) {
        if (names.has(one.name))
            throw new Error(`Two tools are named "${one.name}"`);
        names.add(one.name);
        if (options.readOnly && one.class === "write")
            continue;
        server.registerTool(one.name, {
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
        }, async (input) => {
            try {
                return toolResult(await one.run(input, options.context));
            }
            catch (error) {
                return toolError(error);
            }
        });
    }
    return table.filter((one) => !(options.readOnly && one.class === "write")).map((one) => one.name);
}
