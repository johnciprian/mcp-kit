/** What the server's process and the sandbox's process say to each other, as messages between a parent and its child. */

export interface SandboxLimits {
  /** Milliseconds a script may take, waiting for its calls included. */
  timeoutMs: number;
  /** Bytes of memory the script's engine may use. */
  memoryBytes: number;
  /** How many calls to the host a script may make. */
  maxCalls: number;
  /** Bytes the script's result may be, as JSON. */
  maxResultBytes: number;
}

export const DEFAULT_LIMITS: SandboxLimits = {
  timeoutMs: 30_000,
  memoryBytes: 128 * 1024 * 1024,
  maxCalls: 50,
  maxResultBytes: 256 * 1024,
};

/** Parent to child. */
export type ToSandbox =
  | {
      type: "run";
      script: string;
      /** The namespaces the script sees, each with the names of its functions: `{ factory: ["get"] }`. */
      api: Record<string, string[]>;
      limits: SandboxLimits;
    }
  | { type: "answer"; id: number; ok: true; value: unknown }
  | { type: "answer"; id: number; ok: false; error: string };

/** Child to parent. */
export type FromSandbox =
  | { type: "call"; id: number; namespace: string; name: string; args: unknown[] }
  | { type: "done"; ok: true; result: unknown; logs: string[] }
  | { type: "done"; ok: false; error: string; logs: string[] };
