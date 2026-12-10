/**
 * The authorization server a Claude connector signs in through (OAuth 2.1, public clients, PKCE).
 *
 * The MCP SDK checks a bearer token and serves the discovery documents; it has no authorization
 * server. This is one: where clients, codes and tokens live, how long they last and how they die.
 * Who the person at the login page is belongs to `login.ts`; the HTTP addresses are in `routes.ts`.
 */
import { createHash, randomUUID } from "node:crypto";
import { OAuthError, OAuthErrorCode, type AuthInfo } from "@modelcontextprotocol/server";
import { hashSecret, newSecret, nowSeconds } from "./secrets.js";
import type { SignInStore, StoredClient, StoredCode } from "./store.js";

/** How long an authorization code may wait before it is exchanged. */
export const CODE_TTL_SECONDS = 120;
/** Short, because it is a bearer credential on a phone, and the refresh token makes the shortness free. */
export const ACCESS_TOKEN_TTL_SECONDS = 60 * 60;
/** Each refresh rotates it, so an idle device signs in again after this. */
export const REFRESH_TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60;
/** Registration is open to anyone who can reach the server, so the number of clients is capped. */
export const MAX_CLIENTS = 100;
/**
 * Where an authorization code may be sent unless the server is told otherwise: Claude's two connector
 * callbacks. Registration being open, anyone could otherwise register a client that returns to a host
 * of their own, send the owner a genuine link to the real login page, and collect the code.
 */
export const DEFAULT_REDIRECT_URIS: readonly string[] = [
  "https://claude.ai/api/mcp/auth_callback",
  "https://claude.com/api/mcp/auth_callback",
];
/** The hosts a client's metadata document may be fetched from (CIMD). The server never fetches elsewhere. */
export const DEFAULT_CLIENT_DOCUMENT_HOSTS: readonly string[] = ["claude.ai", "claude.com"];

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

const invalid = (code: OAuthErrorCode | string, message: string) => new OAuthError(code, message);

export class AuthorizationServer {
  private readonly store: SignInStore;
  private readonly resource: URL;
  private readonly redirectUris: readonly string[];
  private readonly documentHosts: readonly string[];
  private readonly fetch: typeof fetch;
  /** Told when a sign-in is revoked, so whoever holds something open for it can end it. */
  onGrantRevoked: ((grant: string) => void) | undefined;

  constructor(options: AuthorizationServerOptions) {
    this.store = options.store;
    this.resource = options.resource;
    this.redirectUris = options.redirectUris ?? DEFAULT_REDIRECT_URIS;
    this.documentHosts = options.clientDocumentHosts ?? DEFAULT_CLIENT_DOCUMENT_HOSTS;
    this.fetch = options.fetch ?? fetch;
    // A client registered under a wider list than today's would otherwise keep its redirect for as
    // long as the file lives.
    for (const client of Object.values(this.store.state.clients)) {
      if (!this.redirectsAllowed(client.redirectUris)) this.removeClient(client.clientId);
    }
  }

  /**
   * Registers a client that asked to be (dynamic client registration). Kept for clients that do not
   * yet send a metadata document; the newer way needs no registration at all.
   */
  async registerClient(input: { name?: string; redirectUris: string[] }): Promise<StoredClient> {
    if (!this.redirectsAllowed(input.redirectUris))
      throw invalid("invalid_redirect_uri", "This server only issues codes to the redirect URIs it is configured for");
    if (!this.makeRoomForClient()) throw invalid(OAuthErrorCode.TemporarilyUnavailable, "Too many registered clients");
    const client: StoredClient = {
      clientId: randomUUID(),
      name: input.name?.slice(0, 200),
      redirectUris: input.redirectUris,
      issuedAt: nowSeconds(),
    };
    this.store.state.clients[client.clientId] = client;
    await this.store.save();
    return client;
  }

  /**
   * The client an id names: a registered one, or one whose id is the https address of its metadata
   * document (CIMD), which is fetched, checked and remembered. Undefined when there is none.
   */
  async client(clientId: string): Promise<StoredClient | undefined> {
    const known = this.store.state.clients[clientId];
    if (known) return known;
    if (!clientId.startsWith("https://")) return undefined;
    let url: URL;
    try {
      url = new URL(clientId);
    } catch {
      return undefined;
    }
    // The server fetches this address, so it is one of a short list of hosts and nothing else: no
    // other host, no port, no credentials in it.
    if (!this.documentHosts.includes(url.hostname) || url.port !== "" || url.username !== "" || url.pathname === "/")
      return undefined;
    let document: { client_id?: unknown; client_name?: unknown; redirect_uris?: unknown };
    try {
      const answer = await this.fetch(url, {
        headers: { accept: "application/json" },
        redirect: "error",
        signal: AbortSignal.timeout(5000),
      });
      if (!answer.ok) return undefined;
      const text = await answer.text();
      if (text.length > 64 * 1024) return undefined;
      document = JSON.parse(text);
    } catch {
      return undefined;
    }
    const redirectUris = Array.isArray(document.redirect_uris)
      ? document.redirect_uris.filter((uri): uri is string => typeof uri === "string")
      : [];
    // The document must name itself, or any page on the host could stand in for the client.
    if (document.client_id !== clientId || !this.redirectsAllowed(redirectUris)) return undefined;
    if (!this.makeRoomForClient()) return undefined;
    const client: StoredClient = {
      clientId,
      name: typeof document.client_name === "string" ? document.client_name.slice(0, 200) : undefined,
      redirectUris,
      issuedAt: nowSeconds(),
      fromDocument: true,
    };
    this.store.state.clients[clientId] = client;
    await this.store.save();
    return client;
  }

  /** Mint a single-use authorization code. Called only once the login has succeeded. */
  async issueCode(client: StoredClient, request: AuthorizationRequest): Promise<string> {
    const code = newSecret();
    this.store.state.codes[hashSecret(code)] = {
      clientId: client.clientId,
      challenge: request.codeChallenge,
      redirectUri: request.redirectUri,
      scopes: request.scopes,
      resource: request.resource,
      expiresAt: nowSeconds() + CODE_TTL_SECONDS,
    };
    await this.store.save();
    return code;
  }

  async exchangeCode(
    client: StoredClient,
    input: { code: string; verifier: string; redirectUri?: string; resource?: string },
  ): Promise<TokenAnswer> {
    const key = hashSecret(input.code);
    const code: StoredCode | undefined = this.store.state.codes[key];
    // One message for all three, since which of them it was is nobody's business but the server's.
    if (code === undefined || code.clientId !== client.clientId || code.expiresAt <= nowSeconds())
      throw invalid(OAuthErrorCode.InvalidGrant, "Invalid or expired authorization code");
    // Spent, and on disk, before anything else can fail: a code is used up by its first exchange
    // whether or not that exchange succeeds, so a replay finds nothing.
    delete this.store.state.codes[key];
    await this.store.save();
    // PKCE: without the verifier an intercepted code is worth nothing.
    const challenge = createHash("sha256").update(input.verifier, "ascii").digest("base64url");
    if (challenge !== code.challenge) throw invalid(OAuthErrorCode.InvalidGrant, "code_verifier does not match the challenge");
    if (input.redirectUri !== undefined && input.redirectUri !== code.redirectUri)
      throw invalid(OAuthErrorCode.InvalidGrant, "redirect_uri does not match the one the code was issued for");
    this.checkResource(input.resource);
    return this.issueTokens(client.clientId, code.scopes, code.resource, randomUUID());
  }

  async exchangeRefreshToken(
    client: StoredClient,
    input: { refreshToken: string; scopes?: string[]; resource?: string },
  ): Promise<TokenAnswer> {
    const key = hashSecret(input.refreshToken);
    // A refresh token arriving a second time means two parties hold it, and nothing here can tell
    // which of them is the phone. So the whole sign-in ends (OAuth 2.1, 4.3.1).
    const spent = this.store.state.spentRefreshTokens[key];
    if (spent !== undefined) {
      this.revokeGrant(spent.grant);
      await this.store.save();
      throw invalid(OAuthErrorCode.InvalidGrant, "Invalid refresh token");
    }
    const stored = this.store.state.refreshTokens[key];
    if (stored === undefined || stored.clientId !== client.clientId || stored.expiresAt <= nowSeconds())
      throw invalid(OAuthErrorCode.InvalidGrant, "Invalid refresh token");
    // A refresh may narrow the scopes it was granted, never widen them.
    if (input.scopes !== undefined && !input.scopes.every((scope) => stored.scopes.includes(scope)))
      throw invalid(OAuthErrorCode.InvalidScope, "A refresh cannot add scopes the sign-in did not grant");
    this.checkResource(input.resource);
    // Rotated: the old refresh token dies as the new one is issued, so a stolen one is good for one
    // use at most.
    delete this.store.state.refreshTokens[key];
    this.store.state.spentRefreshTokens[key] = { grant: stored.grant, expiresAt: stored.expiresAt };
    return this.issueTokens(client.clientId, input.scopes ?? stored.scopes, stored.resource, stored.grant);
  }

  /** The SDK's bearer check calls this for every request to the MCP address. */
  async verifyAccessToken(token: string): Promise<AuthInfo> {
    const stored = this.store.state.accessTokens[hashSecret(token)];
    if (stored === undefined || stored.expiresAt <= nowSeconds())
      throw invalid(OAuthErrorCode.InvalidToken, "Invalid or expired access token");
    return {
      token,
      clientId: stored.clientId,
      scopes: stored.scopes,
      // Always present: the SDK refuses a token without an expiry.
      expiresAt: stored.expiresAt,
      resource: stored.resource === undefined ? undefined : new URL(stored.resource),
      extra: { grant: stored.grant },
    };
  }

  /**
   * End the sign-in a token belongs to: the access token, the refresh token and anything either was
   * rotated into. The case it exists for is "my phone is gone". Unknown tokens, and tokens of another
   * client, are ignored without a word, as RFC 7009 requires.
   */
  async revokeToken(client: StoredClient, token: string): Promise<void> {
    const key = hashSecret(token);
    const stored = this.store.state.accessTokens[key] ?? this.store.state.refreshTokens[key];
    if (stored === undefined || stored.clientId !== client.clientId) return;
    this.revokeGrant(stored.grant);
    await this.store.save();
  }

  /** Whether a request may ask for this resource. Absent is allowed; another server's address is not. */
  checkResource(resource: string | undefined): void {
    if (resource === undefined) return;
    const same = (value: string) => value.replace(/#.*$/, "").replace(/\/$/, "");
    if (same(resource) !== same(this.resource.href))
      throw invalid("invalid_target", `This server issues tokens for ${this.resource.href} only`);
  }

  private async issueTokens(clientId: string, scopes: string[], resource: string | undefined, grant: string): Promise<TokenAnswer> {
    const accessToken = newSecret();
    const refreshToken = newSecret();
    const now = nowSeconds();
    // A token is always for this server, also when the client did not say so, so the bearer check
    // can insist on it.
    const audience = resource ?? this.resource.href;
    this.store.state.accessTokens[hashSecret(accessToken)] = {
      clientId,
      scopes,
      resource: audience,
      expiresAt: now + ACCESS_TOKEN_TTL_SECONDS,
      grant,
    };
    this.store.state.refreshTokens[hashSecret(refreshToken)] = {
      clientId,
      scopes,
      resource: audience,
      expiresAt: now + REFRESH_TOKEN_TTL_SECONDS,
      grant,
    };
    await this.store.save();
    return {
      access_token: accessToken,
      token_type: "bearer",
      expires_in: ACCESS_TOKEN_TTL_SECONDS,
      refresh_token: refreshToken,
      scope: scopes.length > 0 ? scopes.join(" ") : undefined,
    };
  }

  private revokeGrant(grant: string): void {
    for (const table of [this.store.state.accessTokens, this.store.state.refreshTokens]) {
      for (const [key, entry] of Object.entries(table)) {
        if (entry.grant === grant) delete table[key];
      }
    }
    this.onGrantRevoked?.(grant);
  }

  private redirectsAllowed(uris: string[]): boolean {
    return uris.length > 0 && uris.every((uri) => this.redirectUris.includes(uri));
  }

  private removeClient(clientId: string): void {
    const state = this.store.state;
    delete state.clients[clientId];
    const grants = new Set(
      Object.values(state.refreshTokens)
        .filter((token) => token.clientId === clientId)
        .map((token) => token.grant),
    );
    for (const grant of grants) this.revokeGrant(grant);
    for (const table of [state.codes, state.accessTokens, state.refreshTokens]) {
      for (const [key, entry] of Object.entries(table)) {
        if (entry.clientId === clientId) delete table[key];
      }
    }
  }

  /**
   * Make sure one more client fits under MAX_CLIENTS, or answer false. Only a client nobody has
   * signed in through is ever evicted, oldest first: evicting simply the oldest would let a stranger
   * sign the owner out with a hundred registrations, which cost nothing and need no password.
   */
  private makeRoomForClient(): boolean {
    const state = this.store.state;
    const now = nowSeconds();
    const signedIn = new Set<string>();
    for (const table of [state.codes, state.accessTokens, state.refreshTokens]) {
      for (const entry of Object.values(table)) {
        if (entry.expiresAt > now) signedIn.add(entry.clientId);
      }
    }
    const idle = Object.values(state.clients)
      .filter((client) => !signedIn.has(client.clientId))
      .sort((a, b) => a.issuedAt - b.issuedAt);
    while (Object.keys(state.clients).length >= MAX_CLIENTS) {
      const oldest = idle.shift();
      if (oldest === undefined) return false;
      this.removeClient(oldest.clientId);
    }
    return true;
  }
}
