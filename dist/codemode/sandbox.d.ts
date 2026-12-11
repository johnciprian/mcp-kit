import { type SandboxLimits } from "./protocol.js";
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
