import { type AuthInfo } from "@modelcontextprotocol/server";
import type { SignInStore, StoredClient } from "./store.js";
/** How long an authorization code may wait before it is exchanged. */
export declare const CODE_TTL_SECONDS = 120;
/** Short, because it is a bearer credential on a phone, and the refresh token makes the shortness free. */
export declare const ACCESS_TOKEN_TTL_SECONDS: number;
/** Each refresh rotates it, so an idle device signs in again after this. */
export declare const REFRESH_TOKEN_TTL_SECONDS: number;
/**
 * How long a sign-in lasts at most, however often it is refreshed. Without it a sign-in that is used
 * lives for ever, and a device nobody remembers stays signed in.
 */
export declare const GRANT_TTL_SECONDS: number;
/** Registration is open to anyone who can reach the server, so the number of clients is capped. */
export declare const MAX_CLIENTS = 100;
/**
 * Where an authorization code may be sent unless the server is told otherwise: Claude's two connector
 * callbacks. Registration being open, anyone could otherwise register a client that returns to a host
 * of their own, send the owner a genuine link to the real login page, and collect the code.
 */
export declare const DEFAULT_REDIRECT_URIS: readonly string[];
/** The hosts a client's metadata document may be fetched from (CIMD). The server never fetches elsewhere. */
export declare const DEFAULT_CLIENT_DOCUMENT_HOSTS: readonly string[];
export interface TokenAnswer {
    access_token: string;
    token_type: "bearer";
    expires_in: number;
    refresh_token: string;
    scope?: string;
}
export interface AuthorizationRequest {
    redirectUri: string;
    codeChallenge: string;
    scopes: string[];
    state?: string;
    resource?: string;
    /** The network address the login came from. */
    address?: string;
}
/** A sign-in as the owner's list shows it. */
export interface SignIn {
    id: string;
    /** The client's name as it gave it, which anyone can choose. */
    client: string;
    createdAt: number;
    lastUsedAt: number;
    /** When it ends by itself. */
    endsAt: number;
    address?: string;
}
export interface AuthorizationServerOptions {
    store: SignInStore;
    /** The connector's address, such as https://factory-mcp.example.dev/mcp. Tokens are for it and nothing else. */
    resource: URL;
    redirectUris?: readonly string[];
    clientDocumentHosts?: readonly string[];
    /** Fetches a client's metadata document. Tests pass their own. */
    fetch?: typeof fetch;
}
export declare class AuthorizationServer {
    private readonly store;
    private readonly resource;
    private readonly redirectUris;
    private readonly documentHosts;
    private readonly fetch;
    /** Told when a sign-in is revoked, so whoever holds something open for it can end it. */
    onGrantRevoked: ((grant: string) => void) | undefined;
    constructor(options: AuthorizationServerOptions);
    /** The sign-ins that are alive, newest first. */
    signIns(): SignIn[];
    /** End one sign-in, named by its id or by the start of it when that names only one. False when it names none or several. */
    endSignIn(id: string): Promise<boolean>;
    /** End every sign-in. Answers with how many there were. */
    endAllSignIns(): Promise<number>;
    /** Whether a sign-in is still within its time. One that is not is ended here. */
    private grantAlive;
    /** Forget the records of sign-ins that have no token left, or whose time is over. */
    private sweepGrants;
    /**
     * Registers a client that asked to be (dynamic client registration). Kept for clients that do not
     * yet send a metadata document; the newer way needs no registration at all.
     */
    registerClient(input: {
        name?: string;
        redirectUris: string[];
    }): Promise<StoredClient>;
    /**
     * The client an id names: a registered one, or one whose id is the https address of its metadata
     * document (CIMD), which is fetched, checked and remembered. Undefined when there is none.
     */
    client(clientId: string): Promise<StoredClient | undefined>;
    /** Mint a single-use authorization code. Called only once the login has succeeded. */
    issueCode(client: StoredClient, request: AuthorizationRequest): Promise<string>;
    exchangeCode(client: StoredClient, input: {
        code: string;
        verifier: string;
        redirectUri?: string;
        resource?: string;
    }): Promise<TokenAnswer>;
    exchangeRefreshToken(client: StoredClient, input: {
        refreshToken: string;
        scopes?: string[];
        resource?: string;
    }): Promise<TokenAnswer>;
    /** The SDK's bearer check calls this for every request to the MCP address. */
    verifyAccessToken(token: string): Promise<AuthInfo>;
    /**
     * End the sign-in a token belongs to: the access token, the refresh token and anything either was
     * rotated into. The case it exists for is "my phone is gone". Unknown tokens, and tokens of another
     * client, are ignored without a word, as RFC 7009 requires.
     */
    revokeToken(client: StoredClient, token: string): Promise<void>;
    /** Whether a request may ask for this resource. Absent is allowed; another server's address is not. */
    checkResource(resource: string | undefined): void;
    private issueTokens;
    private revokeGrant;
    private redirectsAllowed;
    private removeClient;
    /**
     * Make sure one more client fits under MAX_CLIENTS, or answer false. Only a client nobody has
     * signed in through is ever evicted, oldest first: evicting simply the oldest would let a stranger
     * sign the owner out with a hundred registrations, which cost nothing and need no password.
     */
    private makeRoomForClient;
}
