import { type ToolClass, type ToolDefinition } from "../tools.js";
import { type SandboxLimits } from "./protocol.js";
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
    log?: (run: SandboxRun & {
        script: string;
    }) => void;
}
/** The entries that fit a query best: every word of the query counts where it is found, the name most. */
export declare function searchCatalog(catalog: readonly CatalogEntry[], query: string, limit: number): CatalogEntry[];
export declare function codeModeTools(options: CodeModeOptions): ToolDefinition[];
