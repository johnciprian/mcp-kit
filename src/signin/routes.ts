/**
 * The addresses of the sign-in, as one web-standard handler: discovery, `/authorize` with the login
 * page, `/token`, `/register`, `/revoke`. Everything else is answered with nothing found, so the
 * caller puts its own addresses in front.
 *
 * **No CORS header leaves here.** A connector is a server-side client and needs none, and a header
 * that lets any origin read these answers would let a page in the owner's browser talk to them.
 */
import { OAuthError, OAuthErrorCode } from "@modelcontextprotocol/server";
import type { AuthorizationRequest, AuthorizationServer } from "./authorization.js";
import type { Login } from "./login.js";
import { loginPage, PAGE_HEADERS } from "./page.js";
import type { StoredClient } from "./store.js";

export interface SignInRoutesOptions {
  authorization: AuthorizationServer;
  login: Login;
  /** The public origin, such as https://factory-mcp.example.dev. What the discovery documents name. */
  issuer: URL;
  /** The connector's address under it. */
  resource: URL;
  title: string;
  /** The end of "If you sign in, it can ...", for the login page. */
  grants: string;
  /** The caller's network address for a request, as the lockout and the limits count it. */
  addressOf: (request: Request) => string | undefined;
  /** Requests one address may make to the sign-in's addresses in a minute. */
  perMinute?: number;
  /** Told when a login succeeded, with the client's own name for itself and where the login came from. */
  onSignIn?: (signIn: { client: string; address: string | undefined }) => void;
}

/** The most a request to the sign-in's addresses may carry. Nothing a client sends here is near it. */
export const MAX_BODY_BYTES = 16 * 1024;

/**
 * A request's body as text, refused once it is over the limit: by the length it announces before a
 * byte is read, and by counting while reading, for one that announces none or lies. These addresses
 * answer without a token, so a body is never read whole first and measured after.
 */
export async function limitedBody(request: Request, limit = MAX_BODY_BYTES): Promise<string> {
  const tooLarge = () => new OAuthError(OAuthErrorCode.InvalidRequest, "The request is too large");
  const announced = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(announced) && announced > limit) {
    await request.body?.cancel().catch(() => undefined);
    throw tooLarge();
  }
  if (!request.body) return "";
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > limit) {
      await reader.cancel().catch(() => undefined);
      throw tooLarge();
    }
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", pragma: "no-cache", ...headers },
  });

const refused = (error: unknown): Response => {
  if (OAuthError.isInstance(error)) {
    const status = error.code === OAuthErrorCode.InvalidClient ? 401 : error.code === OAuthErrorCode.TemporarilyUnavailable ? 503 : 400;
    return json(error.toResponseObject(), status);
  }
  console.error(`sign-in: ${error instanceof Error ? error.message : String(error)}`);
  return json({ error: "server_error", error_description: "Something went wrong on the server" }, 500);
};

/** The discovery documents (RFC 8414 and RFC 9728). */
export function discovery(options: Pick<SignInRoutesOptions, "issuer" | "resource" | "title">) {
  const at = (path: string) => new URL(path, options.issuer).href;
  return {
    authorizationServer: {
      issuer: options.issuer.href.replace(/\/$/, ""),
      authorization_endpoint: at("/authorize"),
      token_endpoint: at("/token"),
      registration_endpoint: at("/register"),
      revocation_endpoint: at("/revoke"),
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      revocation_endpoint_auth_methods_supported: ["none"],
      // A client may name itself by the address of its metadata document and skip registration.
      client_id_metadata_document_supported: true,
    },
    protectedResource: {
      resource: options.resource.href,
      authorization_servers: [options.issuer.href.replace(/\/$/, "")],
      bearer_methods_supported: ["header"],
      resource_name: options.title,
    },
  };
}

export function signInRoutes(options: SignInRoutesOptions): (request: Request) => Promise<Response | undefined> {
  const { authorization, login } = options;
  const documents = discovery(options);
  const resourcePath = options.resource.pathname === "/" ? "" : options.resource.pathname;
  const perMinute = options.perMinute ?? 30;
  const seen = new Map<string, { count: number; since: number }>();
  /** True when this address has asked too often. The table is bounded: it forgets after a minute. */
  const tooOften = (request: Request): boolean => {
    const now = Date.now();
    if (seen.size > 10_000) for (const [key, entry] of seen) if (now - entry.since > 60_000) seen.delete(key);
    const key = options.addressOf(request) ?? "unknown";
    const entry = seen.get(key);
    if (!entry || now - entry.since > 60_000) {
      seen.set(key, { count: 1, since: now });
      return false;
    }
    entry.count += 1;
    return entry.count > perMinute;
  };

  const form = async (request: Request): Promise<URLSearchParams> => {
    const type = (request.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase();
    if (type !== "application/x-www-form-urlencoded")
      throw new OAuthError(OAuthErrorCode.InvalidRequest, "Send application/x-www-form-urlencoded");
    return new URLSearchParams(await limitedBody(request));
  };

  const clientOf = async (id: string | null): Promise<StoredClient> => {
    const client = id ? await authorization.client(id) : undefined;
    if (!client) throw new OAuthError(OAuthErrorCode.InvalidClient, "Unknown client");
    return client;
  };

  /** `/authorize`, GET and POST. Until the client and its redirect are known, a refusal is a page, never a redirect. */
  const authorize = async (request: Request, params: URLSearchParams): Promise<Response> => {
    const page = (status: number, text: string) => new Response(text, { status, headers: PAGE_HEADERS });
    const client = params.get("client_id") ? await authorization.client(params.get("client_id") ?? "") : undefined;
    if (!client) return page(400, "This sign-in link names a client this server does not know.");
    const redirectUri = params.get("redirect_uri") ?? (client.redirectUris.length === 1 ? client.redirectUris[0] : undefined);
    if (!redirectUri || !client.redirectUris.includes(redirectUri))
      return page(400, "This sign-in link would return to an address its client is not registered for.");
    const back = (error: string, description: string): Response => {
      const target = new URL(redirectUri);
      target.searchParams.set("error", error);
      target.searchParams.set("error_description", description);
      if (params.get("state")) target.searchParams.set("state", params.get("state") ?? "");
      return Response.redirect(target.href, 302);
    };
    if (params.get("response_type") !== "code") return back("unsupported_response_type", "Only response_type=code");
    const codeChallenge = params.get("code_challenge");
    if (!codeChallenge || params.get("code_challenge_method") !== "S256")
      return back("invalid_request", "A code_challenge with code_challenge_method=S256 is required");
    const resource = params.get("resource") ?? undefined;
    try {
      authorization.checkResource(resource);
    } catch (error) {
      return back("invalid_target", (error as Error).message);
    }
    const asked: AuthorizationRequest = {
      redirectUri,
      codeChallenge,
      scopes: (params.get("scope") ?? "").split(" ").filter(Boolean),
      state: params.get("state") ?? undefined,
      resource,
      address: options.addressOf(request),
    };
    const show = (status: number, error?: string) =>
      page(
        status,
        loginPage({
          title: options.title,
          client: client.name ?? "An app",
          returnsTo: new URL(redirectUri).host,
          grants: options.grants,
          error,
          hidden: {
            client_id: client.clientId,
            redirect_uri: redirectUri,
            response_type: "code",
            code_challenge: codeChallenge,
            code_challenge_method: "S256",
            state: asked.state,
            scope: asked.scopes.length > 0 ? asked.scopes.join(" ") : undefined,
            resource,
          },
        }),
      );
    if (request.method !== "POST" || !params.has("login_password")) return show(200);
    const ok = await login({
      password: params.get("login_password") ?? "",
      code: params.get("totp_code") ?? "",
      address: options.addressOf(request),
    });
    if (!ok) return show(401, "That didn't work. Check the password and the code, and try again.");
    options.onSignIn?.({ client: client.name ?? "An app", address: asked.address });
    const target = new URL(redirectUri);
    target.searchParams.set("code", await authorization.issueCode(client, asked));
    if (asked.state !== undefined) target.searchParams.set("state", asked.state);
    return Response.redirect(target.href, 302);
  };

  return async (request) => {
    const url = new URL(request.url);
    const path = url.pathname;
    const get = request.method === "GET";
    const post = request.method === "POST";
    if (get && path === "/.well-known/oauth-authorization-server") return json(documents.authorizationServer, 200, { "cache-control": "public, max-age=3600" });
    if (get && (path === `/.well-known/oauth-protected-resource${resourcePath}` || path === "/.well-known/oauth-protected-resource"))
      return json(documents.protectedResource, 200, { "cache-control": "public, max-age=3600" });
    if (!["/authorize", "/token", "/register", "/revoke"].includes(path)) return undefined;
    if (tooOften(request)) return json({ error: "too_many_requests", error_description: "Try again in a minute" }, 429, { "retry-after": "60" });
    try {
      if (path === "/authorize" && get) return await authorize(request, url.searchParams);
      if (path === "/authorize" && post) return await authorize(request, await form(request));
      if (!post) return json({ error: "method_not_allowed" }, 405, { allow: path === "/authorize" ? "GET, POST" : "POST" });

      if (path === "/token") {
        const body = await form(request);
        const client = await clientOf(body.get("client_id"));
        const grant = body.get("grant_type");
        const resource = body.get("resource") ?? undefined;
        if (grant === "authorization_code") {
          const code = body.get("code");
          const verifier = body.get("code_verifier");
          if (!code || !verifier) throw new OAuthError(OAuthErrorCode.InvalidRequest, "code and code_verifier are required");
          return json(await authorization.exchangeCode(client, { code, verifier, redirectUri: body.get("redirect_uri") ?? undefined, resource }));
        }
        if (grant === "refresh_token") {
          const refreshToken = body.get("refresh_token");
          if (!refreshToken) throw new OAuthError(OAuthErrorCode.InvalidRequest, "refresh_token is required");
          const scope = body.get("scope");
          return json(
            await authorization.exchangeRefreshToken(client, { refreshToken, scopes: scope ? scope.split(" ").filter(Boolean) : undefined, resource }),
          );
        }
        throw new OAuthError(OAuthErrorCode.UnsupportedGrantType, "Only authorization_code and refresh_token");
      }

      if (path === "/register") {
        const text = await limitedBody(request);
        let body: { client_name?: unknown; redirect_uris?: unknown };
        try {
          body = JSON.parse(text);
        } catch {
          throw new OAuthError("invalid_client_metadata", "Send JSON");
        }
        const redirectUris = Array.isArray(body.redirect_uris) ? body.redirect_uris.filter((uri): uri is string => typeof uri === "string") : [];
        const client = await authorization.registerClient({
          name: typeof body.client_name === "string" ? body.client_name : undefined,
          redirectUris,
        });
        return json(
          {
            client_id: client.clientId,
            client_id_issued_at: client.issuedAt,
            client_name: client.name,
            redirect_uris: client.redirectUris,
            token_endpoint_auth_method: "none",
            grant_types: ["authorization_code", "refresh_token"],
            response_types: ["code"],
          },
          201,
        );
      }

      // /revoke
      const body = await form(request);
      const client = await clientOf(body.get("client_id"));
      const token = body.get("token");
      if (!token) throw new OAuthError(OAuthErrorCode.InvalidRequest, "token is required");
      await authorization.revokeToken(client, token);
      return json({});
    } catch (error) {
      return refused(error);
    }
  };
}
