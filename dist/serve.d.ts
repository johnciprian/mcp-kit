import { type ServerType } from "@hono/node-server";
import { McpServer } from "@modelcontextprotocol/server";
import { type SignIn } from "./signin/authorization.js";
import { type ToolDefinition } from "./tools.js";
export declare const MCP_PATH = "/mcp";
export interface KitServerOptions {
    /** A short machine name, such as "factory". */
    name: string;
    /** What a person reads, such as "AI Factory". */
    title: string;
    version: string;
    /** What a model is told about the server when it connects. */
    instructions?: string;
    /** The public origin the server is reached at, such as https://factory-mcp.example.dev. */
    publicUrl: string;
    /** The file that keeps who is signed in. */
    storePath: string;
    password: string;
    totpSecret: string;
    /** Leaves the write tools out. */
    readOnly: boolean;
    tools: readonly ToolDefinition[];
    /** The end of "If you sign in, it can ...", for the login page. Without it, made from the tool table. */
    grants?: string;
    /** Anything else a server registers: resources, prompts, a skill. Called for every request's server. */
    extend?: (server: McpServer) => void;
    /**
     * The server's pictures, as a client shows them beside its name. Each is answered at its path
     * without a sign-in, since a client fetches it before anyone has signed in, and named to clients
     * by its address on the public origin. The first one is the welcome page's.
     */
    icons?: readonly KitIcon[];
    /** Where an authorization code may be sent. Without it, Claude's connector callbacks. */
    redirectUris?: readonly string[];
    log?: (line: string) => void;
    /** Told when someone signed in, after the log has it. For a server that tells its owner. */
    onSignIn?: (signIn: {
        client: string;
        address: string | undefined;
    }) => void;
    /**
     * A socket file the owner's program reaches the sign-ins through (`mcp-kit-sign-ins`: list them, end
     * one, end all). Only the user the server runs as can open it, and no address of the server leads
     * to it. Without it there is none.
     */
    adminSocket?: string;
}
/** The sign-ins, for the owner: what `mcp-kit-sign-ins` shows and does. */
export interface SignIns {
    list: () => SignIn[];
    end: (id: string) => Promise<boolean>;
    endAll: () => Promise<number>;
}
export interface KitIcon {
    /** Where it is answered, such as "/icon-192.png". */
    path: string;
    /** Its media type, such as "image/png". */
    type: string;
    /** Its sizes as a client reads them, such as ["192x192"]. */
    sizes?: string[];
    body: Uint8Array;
}
export interface KitServer {
    /** One request. `remoteAddress` is the connection's, for when no proxy header names the caller. */
    fetch: (request: Request, remoteAddress?: string) => Promise<Response>;
    /** The tools this server registers, after `readOnly`. */
    toolNames: string[];
    signIns: SignIns;
    /** Listens, and proves that the MCP address refuses a request without a token before it resolves. */
    start: (bind: {
        port: number;
        hostname: string;
    }) => Promise<ServerType>;
}
export declare function createKitServer(options: KitServerOptions): Promise<KitServer>;
/**
 * Proves that the MCP address refuses a request that carries no token, by sending one. That the
 * sign-in is configured says nothing about whether a check stands in front of the address; this
 * asks the running server itself, and a server that answers anything but 401 does not stay up.
 */
export declare function assertEnforced(url: string, host: string): Promise<void>;
