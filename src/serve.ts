/**
 * The frame of a server: one handler that answers the sign-in's addresses, a welcome page, and the
 * MCP address behind the bearer check, stateless, on the 2026-07-28 revision of MCP.
 *
 * A server gives its name, its tools and its settings, and gets something to listen with.
 */
import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { chmodSync, rmSync } from "node:fs";
import { createServer as createSocketServer, type Server as SocketServer } from "node:net";
import { serve as listen, type ServerType } from "@hono/node-server";
import {
  type AuthInfo,
  bearerAuthChallengeResponse,
  createMcpHandler,
  getOAuthProtectedResourceMetadataUrl,
  hostHeaderValidationResponse,
  McpServer,
  verifyBearerToken,
} from "@modelcontextprotocol/server";
import { AuthorizationServer, type SignIn } from "./signin/authorization.js";
import { createLogin } from "./signin/login.js";
import { PAGE_HEADERS, welcomePage } from "./signin/page.js";
import { signInRoutes } from "./signin/routes.js";
import { SignInStore } from "./signin/store.js";
import { registerTools, type ToolDefinition } from "./tools.js";

export const MCP_PATH = "/mcp";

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
  onSignIn?: (signIn: { client: string; address: string | undefined }) => void;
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
  start: (bind: { port: number; hostname: string }) => Promise<ServerType>;
}

export async function createKitServer(options: KitServerOptions): Promise<KitServer> {
  const log = options.log ?? ((line: string) => console.error(`[${options.name}] ${line}`));
  const issuer = new URL(options.publicUrl);
  if (issuer.protocol !== "https:" && issuer.hostname !== "localhost" && issuer.hostname !== "127.0.0.1")
    throw new Error("The public URL must be https: tokens and the login password cross it.");
  if (issuer.pathname !== "/" || issuer.search !== "" || issuer.hash !== "")
    throw new Error("The public URL is an origin, such as https://name.example.dev, with no path.");
  if (options.password.length < 12) throw new Error("The login password must have at least 12 characters.");
  const resource = new URL(MCP_PATH, issuer);
  const store = await SignInStore.open(options.storePath);
  const authorization = new AuthorizationServer({ store, resource, redirectUris: options.redirectUris });
  // New login secrets end what the old ones let in: whoever changes a password does it to lock someone out.
  const salt = store.state.secrets?.salt ?? randomBytes(16).toString("hex");
  const secrets = scryptSync(`${options.password}\0${options.totpSecret.replace(/[\s=]/g, "").toUpperCase()}`, salt, 32);
  const known = store.state.secrets;
  if (known === undefined || !timingSafeEqual(Buffer.from(known.hash, "hex"), secrets)) {
    const ended = known === undefined ? 0 : await authorization.endAllSignIns();
    store.state.secrets = { salt, hash: secrets.toString("hex") };
    await store.save();
    if (known !== undefined) log(`the login's password or authenticator secret changed: ${ended} sign-ins ended`);
  }
  const signIns: SignIns = {
    list: () => authorization.signIns(),
    end: (id) => authorization.endSignIn(id),
    endAll: () => authorization.endAllSignIns(),
  };
  const login = createLogin({ store, password: options.password, totpSecret: options.totpSecret, log });

  const writes = options.tools.filter((one) => one.class === "write");
  const grants =
    options.grants ??
    (options.readOnly || writes.length === 0
      ? `read what ${options.title} holds. This server is read-only, so it cannot change anything.`
      : `read what ${options.title} holds, and change it: ${writes.map((one) => one.title.toLowerCase()).join(", ")}.`);

  const icons = options.icons ?? [];
  for (const icon of icons) {
    // A picture is answered before the sign-in's addresses are looked at, so it may not take one of theirs.
    if (!/^\/[a-z0-9][a-z0-9._-]*\.(png|svg|ico|jpg|webp)$/i.test(icon.path))
      throw new Error(`An icon's path is one file name with a picture's ending, such as /icon-192.png, not "${icon.path}".`);
  }
  const advertised = icons.map((icon) => ({
    src: new URL(icon.path, issuer).href,
    mimeType: icon.type,
    ...(icon.sizes ? { sizes: icon.sizes } : {}),
  }));

  let toolNames: string[] = [];
  const build = (auth?: AuthInfo) => {
    const server = new McpServer(
      { name: options.name, title: options.title, version: options.version, ...(advertised.length > 0 ? { icons: advertised } : {}) },
      { instructions: options.instructions },
    );
    toolNames = registerTools(server, options.tools, { readOnly: options.readOnly, context: { auth } });
    options.extend?.(server);
    return server;
  };
  // Once now, so a table with two tools of one name stops the server from starting, not a request.
  build();
  // One server per request, with nothing kept between two: a restart or a second copy loses nothing.
  const mcp = createMcpHandler((context) => build(context.authInfo), {
    onerror: (error) => log(`mcp: ${error.message}`),
  });
  const bearer = {
    verifier: { verifyAccessToken: (token: string) => authorization.verifyAccessToken(token) },
    resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(resource),
    // A token minted for another server is not accepted here.
    expectedResource: resource,
  };
  /**
   * The verified sign-in of a request, or the refusal to send. Told apart by a field, never by
   * `instanceof Response`: the listener replaces the global `Response` class, so an answer the SDK
   * made is not an instance of the one this file sees, and a check by class let every request
   * without a token through. The start-up guard found that, which is what it is there for.
   */
  const gate = async (request: Request): Promise<{ auth: AuthInfo } | { refusal: Response }> => {
    try {
      return { auth: await verifyBearerToken(request.headers.get("authorization"), bearer) };
    } catch (error) {
      return { refusal: bearerAuthChallengeResponse(error, bearer) };
    }
  };

  const addresses = new WeakMap<Request, string>();
  const addressOf = (request: Request): string | undefined => {
    // In front of this process stands exactly one proxy that ends TLS (the tunnel), and the last
    // address in X-Forwarded-For is the one it added: the caller's. Anything before it the caller wrote.
    const forwarded = request.headers.get("x-forwarded-for")?.split(",").pop()?.trim();
    return forwarded || addresses.get(request);
  };
  const signIn = signInRoutes({
    authorization,
    login,
    issuer,
    resource,
    title: options.title,
    grants,
    addressOf,
    onSignIn: (who) => {
      // The name is the client's own word for itself, so it is quoted and cut.
      log(`signed in: ${JSON.stringify(who.client.slice(0, 80))} from ${who.address ?? "unknown"}`);
      options.onSignIn?.(who);
    },
  });
  const allowedHosts = [issuer.hostname, "localhost", "127.0.0.1"];

  const fetch = async (request: Request, remoteAddress?: string): Promise<Response> => {
    if (remoteAddress) addresses.set(request, remoteAddress);
    const url = new URL(request.url);
    // No preflight is answered and no CORS header is sent: a page in a browser has no business here.
    if (request.method === "OPTIONS") return new Response(null, { status: 405, headers: { allow: "GET, POST" } });
    const wrongHost = hostHeaderValidationResponse(request, allowedHosts);
    if (wrongHost) return wrongHost;
    if (url.pathname === MCP_PATH) {
      const checked = await gate(request);
      if ("refusal" in checked) return checked.refusal;
      return mcp.fetch(request, { authInfo: checked.auth });
    }
    const icon = request.method === "GET" ? icons.find((one) => one.path === url.pathname) : undefined;
    if (icon)
      return new Response(new Blob([icon.body as Uint8Array<ArrayBuffer>]), { headers: { "content-type": icon.type, "cache-control": "public, max-age=86400", "x-content-type-options": "nosniff" } });
    const answered = await signIn(request);
    if (answered) return answered;
    if (url.pathname === "/" && request.method === "GET")
      return new Response(welcomePage({ title: options.title, connectorUrl: resource.href, icon: icons[0]?.path }), {
        // The page may load the server's own picture and nothing else.
        headers: icons.length > 0 ? { ...PAGE_HEADERS, "content-security-policy": `${PAGE_HEADERS["content-security-policy"]}; img-src 'self'` } : PAGE_HEADERS,
      });
    if (url.pathname === "/health" && request.method === "GET") return Response.json({ ok: true });
    return Response.json({ error: "not_found" }, { status: 404 });
  };

  return {
    fetch,
    get toolNames() {
      return toolNames;
    },
    signIns,
    start: async (bind) => {
      const server = await new Promise<ServerType>((resolve) => {
        const started = listen(
          {
            fetch: (request: Request, env: { incoming?: { socket?: { remoteAddress?: string } } }) =>
              fetch(request, env?.incoming?.socket?.remoteAddress),
            port: bind.port,
            hostname: bind.hostname,
          },
          () => resolve(started),
        );
      });
      try {
        await assertEnforced(`http://127.0.0.1:${bind.port}${MCP_PATH}`, issuer.hostname);
      } catch (error) {
        server.close();
        throw error;
      }
      if (options.adminSocket) {
        const admin = await listenForOwner(options.adminSocket, signIns, log);
        server.on("close", () => admin.close());
      }
      log(`ready on ${bind.hostname}:${bind.port} as ${resource.href}, sign-in enforcing, ${options.readOnly ? "read-only" : "reads and writes"}, ${toolNames.length} tools`);
      return server;
    },
  };
}

/**
 * The owner's door to the sign-ins: a socket file, one line of JSON in, one line out. It is a file of
 * the server's own user with mode 0600, so it is reached from inside the machine by that user and by
 * nobody over the network.
 */
async function listenForOwner(path: string, signIns: SignIns, log: (line: string) => void): Promise<SocketServer> {
  rmSync(path, { force: true });
  const server = createSocketServer((socket) => {
    let text = "";
    socket.setEncoding("utf8");
    socket.on("error", () => undefined);
    socket.on("data", (chunk: string) => {
      text += chunk;
      if (text.length > 4096) return socket.destroy();
      const end = text.indexOf("\n");
      if (end === -1) return;
      const line = text.slice(0, end);
      text = "";
      void (async () => {
        let answer: unknown;
        try {
          const asked = JSON.parse(line) as { command?: unknown; id?: unknown };
          if (asked.command === "list") answer = { signIns: signIns.list() };
          else if (asked.command === "end" && typeof asked.id === "string") {
            const ended = await signIns.end(asked.id);
            if (ended) log(`sign-in ${asked.id} ended by the owner`);
            answer = { ended };
          } else if (asked.command === "end-all") {
            const ended = await signIns.endAll();
            log(`all ${ended} sign-ins ended by the owner`);
            answer = { ended };
          } else answer = { error: "The commands are list, end with an id, and end-all" };
        } catch (error) {
          answer = { error: error instanceof Error ? error.message : String(error) };
        }
        socket.end(`${JSON.stringify(answer)}\n`);
      })();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    // The mask closes the file to everyone else from the moment it exists.
    const before = process.umask(0o177);
    server.listen(path, () => {
      process.umask(before);
      chmodSync(path, 0o600);
      resolve();
    });
  });
  return server;
}

/**
 * Proves that the MCP address refuses a request that carries no token, by sending one. That the
 * sign-in is configured says nothing about whether a check stands in front of the address; this
 * asks the running server itself, and a server that answers anything but 401 does not stay up.
 */
export async function assertEnforced(url: string, host: string): Promise<void> {
  const answer = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", host },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
  await answer.body?.cancel();
  if (answer.status !== 401)
    throw new Error(`The MCP address answered ${answer.status} to a request without a token. It must answer 401, so the server stops.`);
}
