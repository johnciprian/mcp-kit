/** What the server's process and the sandbox's process say to each other, as messages between a parent and its child. */
export const DEFAULT_LIMITS = {
    timeoutMs: 30_000,
    memoryBytes: 128 * 1024 * 1024,
    maxCalls: 50,
    maxResultBytes: 256 * 1024,
};
