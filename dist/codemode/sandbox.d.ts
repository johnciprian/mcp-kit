import { type FromSandbox, type SandboxLimits } from "./protocol.js";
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
    calls: {
        call: string;
        ok: boolean;
    }[];
    milliseconds: number;
}
export interface Sandbox {
    run(script: string, api: SandboxApi, limits?: Partial<SandboxLimits>): Promise<SandboxRun>;
}
/** Whether what the other side sent has the shape of one of its messages. */
export declare function isFromSandbox(message: unknown): message is FromSandbox;
export interface ProcessSandboxOptions {
    /** The file the sandbox's process runs. Without it, the one beside this file. */
    entry?: string;
    /** Extra arguments for the runtime, before the file. Tests use it to load TypeScript. */
    execArgv?: string[];
    /** How many scripts may run at once, 4 without it. Each is a process with an engine of its own. */
    maxRunning?: number;
}
export declare class ProcessSandbox implements Sandbox {
    private readonly entry;
    private readonly execArgv;
    private readonly maxRunning;
    private running;
    constructor(options?: ProcessSandboxOptions);
    run(script: string, api: SandboxApi, limits?: Partial<SandboxLimits>): Promise<SandboxRun>;
}
/** The most one message between a server and its sandbox may be. An answer of the server's API is the largest. */
export declare const MAX_MESSAGE_BYTES: number;
/**
 * Splits what a connection delivers into its messages, one line of JSON each. A line over the limit
 * or one that is not JSON ends the reading: `broken` is told, once.
 */
export declare function lineReader(message: (value: unknown) => void, broken: (why: string) => void): (chunk: string) => void;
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
export declare class RemoteSandbox implements Sandbox {
    private readonly host;
    private readonly port;
    constructor(options: RemoteSandboxOptions);
    run(script: string, api: SandboxApi, limits?: Partial<SandboxLimits>): Promise<SandboxRun>;
}
