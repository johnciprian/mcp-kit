import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { z } from "zod";
import { codeModeTools, createKitServer, decodeBase32, ProcessSandbox, tool, toolClasses, toolContent, toolResult, totpCode, type KitServer } from "../src/index.js";

const PUBLIC = "https://kit.test";
const PASSWORD = "correct horse battery";
const TOTP = "JBSWY3DPEHPK3PXP";
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
const sandbox = new ProcessSandbox({
  entry: new URL("../src/codemode/sandbox-process.ts", import.meta.url).pathname,
  execArgv: ["--import", "tsx"],
});

const things = [
  { id: 1, name: "alpha", state: "open" },
  { id: 2, name: "beta", state: "closed" },
  { id: 3, name: "gamma", state: "open" },
];
const closed: number[] = [];
const table = [
  ...codeModeTools({
    prefix: "things",
    subject: "the list of things",
    usage: 'Call `await things.get(path)`. Example: `const all = await things.get("/things"); return all.filter(t => t.state === "open").length;`',
    api: {
      things: {
        get: async (path) => {
          if (path === "/things") return things;
          throw new Error(`Nothing at ${String(path)}`);
        },
      },
    },
    catalog: [
      { name: "GET /things", summary: "Every thing with its state.", detail: "Returns [{ id, name, state }]. state is open or closed." },
      { name: "GET /colours", summary: "The colours a thing can have." },
    ],
    sandbox,
  }),
  tool({
    name: "things_close",
    title: "Close a thing",
    description: "Closes one thing by its id.",
    class: "write",
    idempotent: true,
    input: z.object({ id: z.number().int() }),
    run: async ({ id }) => {
      closed.push(id);
      return { closed: id };
    },
  }),
];

async function server(readOnly = false, folder = mkdtempSync(join(tmpdir(), "mcp-kit-"))) {
  const logs: string[] = [];
  const kit = await createKitServer({
    name: "things",
    title: "Things",
    version: "0.0.1",
    publicUrl: PUBLIC,
    storePath: join(folder, "sign-ins.json"),
    password: PASSWORD,
    totpSecret: TOTP,
    readOnly,
    tools: table,
    log: (line) => logs.push(line),
  });
  return { kit, folder, logs };
}

const ask = (kit: KitServer, path: string, init: RequestInit = {}, address = "203.0.113.7") =>
  kit.fetch(new Request(`${PUBLIC}${path}`, { redirect: "manual", ...init, headers: { host: "kit.test", "x-forwarded-for": address, ...init.headers } }));
const post = (kit: KitServer, path: string, fields: Record<string, string>, address?: string) =>
  ask(
    kit,
    path,
    { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(fields).toString() },
    address,
  );
const code = () => totpCode(decodeBase32(TOTP), Math.floor(Date.now() / 30_000));

/** The whole sign-in as a connector does it. Answers with the tokens and the client. */
async function signIn(kit: KitServer) {
  const registered = await ask(kit, "/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_name: "Claude", redirect_uris: [REDIRECT] }),
  });
  assert.equal(registered.status, 201);
  const { client_id: clientId } = (await registered.json()) as { client_id: string };
  const verifier = randomBytes(32).toString("base64url");
  const request = {
    client_id: clientId,
    redirect_uri: REDIRECT,
    response_type: "code",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    state: "abc",
    resource: `${PUBLIC}/mcp`,
  };
  const page = await ask(kit, `/authorize?${new URLSearchParams(request)}`);
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /Sign in to Things/);
  assert.match(html, /returning to claude\.ai/);
  const back = await post(kit, "/authorize", { ...request, login_password: PASSWORD, totp_code: code() });
  assert.equal(back.status, 302);
  const target = new URL(back.headers.get("location") ?? "");
  assert.equal(target.origin + target.pathname, REDIRECT);
  assert.equal(target.searchParams.get("state"), "abc");
  const authorizationCode = target.searchParams.get("code") ?? "";
  const exchanged = await post(kit, "/token", {
    grant_type: "authorization_code",
    client_id: clientId,
    code: authorizationCode,
    code_verifier: verifier,
    redirect_uri: REDIRECT,
  });
  assert.equal(exchanged.status, 200);
  const tokens = (await exchanged.json()) as { access_token: string; refresh_token: string };
  return { clientId, tokens, request, verifier, authorizationCode };
}

async function connect(kit: KitServer, token: string) {
  const client = new Client({ name: "test", version: "0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${PUBLIC}/mcp`), {
      fetch: (input, init) => {
        const request = new Request(input as string | URL, init as RequestInit);
        request.headers.set("host", "kit.test");
        return kit.fetch(request);
      },
      requestInit: { headers: { authorization: `Bearer ${token}` } },
    }),
  );
  return client;
}

test("the MCP address refuses a request without a token, and says where to sign in", async () => {
  const { kit } = await server();
  const refused = await ask(kit, "/mcp", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  assert.equal(refused.status, 401);
  assert.match(refused.headers.get("www-authenticate") ?? "", /resource_metadata="https:\/\/kit\.test\/\.well-known\/oauth-protected-resource\/mcp"/);
  const wrong = await ask(kit, "/mcp", { method: "POST", headers: { authorization: "Bearer nothing", "content-type": "application/json" }, body: "{}" });
  assert.equal(wrong.status, 401);

  const resource = (await (await ask(kit, "/.well-known/oauth-protected-resource/mcp")).json()) as Record<string, unknown>;
  assert.deepEqual(resource.authorization_servers, [PUBLIC]);
  assert.equal(resource.resource, `${PUBLIC}/mcp`);
  const metadata = await ask(kit, "/.well-known/oauth-authorization-server");
  const issuer = (await metadata.json()) as Record<string, unknown>;
  assert.equal(issuer.issuer, PUBLIC);
  assert.equal(issuer.token_endpoint, `${PUBLIC}/token`);
  assert.deepEqual(issuer.code_challenge_methods_supported, ["S256"]);
  // No answer of this server may be read by a page in a browser.
  assert.equal(metadata.headers.get("access-control-allow-origin"), null);
  assert.equal((await ask(kit, "/token", { method: "OPTIONS" })).status, 405);
  assert.equal((await kit.fetch(new Request("https://evil.test/mcp", { method: "POST", headers: { host: "evil.test" } }))).status, 403);
  assert.match(await (await ask(kit, "/")).text(), /Things is running/);
});

test("a connector signs in, lists the tools by class, searches, runs a script and writes", async () => {
  const { kit, folder } = await server();
  const { tokens } = await signIn(kit);
  const client = await connect(kit, tokens.access_token);
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((one) => one.name).sort(), ["things_close", "things_execute", "things_search"]);
  assert.deepEqual(toolClasses(table), { things_search: "read", things_execute: "read", things_close: "write" });
  const hints = Object.fromEntries(tools.map((one) => [one.name, one.annotations?.readOnlyHint]));
  assert.deepEqual(hints, { things_search: true, things_execute: true, things_close: false });

  const found = await client.callTool({ name: "things_search", arguments: { query: "state of things" } });
  assert.equal((found.structuredContent as { results: { name: string }[] }).results[0]?.name, "GET /things");

  const ran = await client.callTool({
    name: "things_execute",
    arguments: { script: 'const all = await things.get("/things"); console.log("had", all.length); return all.filter(t => t.state === "open").map(t => t.name);' },
  });
  assert.deepEqual(ran.structuredContent, { result: ["alpha", "gamma"], logs: ["had 3"], calls: 1 });

  const failed = await client.callTool({ name: "things_execute", arguments: { script: 'return await things.get("/nothing")' } });
  assert.equal(failed.isError, true);
  assert.match((failed.content as { text: string }[])[0]?.text ?? "", /Nothing at \/nothing[\s\S]*things\.get\("\/nothing"\) \(failed\)/);

  const wrote = await client.callTool({ name: "things_close", arguments: { id: 2 } });
  assert.deepEqual(wrote.structuredContent, { closed: 2 });
  assert.deepEqual(closed, [2]);
  await client.close();

  // The file holds no working credential, and only its owner can read it.
  const file = join(folder, "sign-ins.json");
  assert.equal(statSync(file).mode & 0o777, 0o600);
  const text = readFileSync(file, "utf8");
  assert.ok(!text.includes(tokens.access_token) && !text.includes(tokens.refresh_token) && !text.includes(PASSWORD));
});

test("a read-only server has no write tool", async () => {
  const { kit } = await server(true);
  const { tokens } = await signIn(kit);
  const client = await connect(kit, tokens.access_token);
  assert.deepEqual((await client.listTools()).tools.map((one) => one.name).sort(), ["things_execute", "things_search"]);
  const refused = await client.callTool({ name: "things_close", arguments: { id: 1 } }).catch((error: Error) => error);
  assert.ok(refused instanceof Error || (refused as { isError?: boolean }).isError === true);
  await client.close();
});

test("a code is good once, a refresh token rotates, and using an old one ends the sign-in", async () => {
  const { kit, folder } = await server();
  const { clientId, tokens, verifier, authorizationCode } = await signIn(kit);
  const replay = await post(kit, "/token", { grant_type: "authorization_code", client_id: clientId, code: authorizationCode, code_verifier: verifier });
  assert.equal(replay.status, 400);

  const refreshed = await post(kit, "/token", { grant_type: "refresh_token", client_id: clientId, refresh_token: tokens.refresh_token });
  assert.equal(refreshed.status, 200);
  const next = (await refreshed.json()) as { access_token: string; refresh_token: string };
  assert.notEqual(next.refresh_token, tokens.refresh_token);

  // A restart keeps the sign-in.
  const again = await server(false, folder);
  await (await connect(again.kit, next.access_token)).close();

  // The first refresh token a second time: two parties hold it, so everything of this sign-in ends.
  const stolen = await post(again.kit, "/token", { grant_type: "refresh_token", client_id: clientId, refresh_token: tokens.refresh_token });
  assert.equal(stolen.status, 400);
  const dead = await ask(again.kit, "/mcp", { method: "POST", headers: { authorization: `Bearer ${next.access_token}`, "content-type": "application/json" }, body: "{}" });
  assert.equal(dead.status, 401);
});

test("revoking either token ends the sign-in", async () => {
  const { kit } = await server();
  const { clientId, tokens } = await signIn(kit);
  assert.equal((await post(kit, "/revoke", { client_id: clientId, token: tokens.refresh_token })).status, 200);
  const dead = await ask(kit, "/mcp", { method: "POST", headers: { authorization: `Bearer ${tokens.access_token}`, "content-type": "application/json" }, body: "{}" });
  assert.equal(dead.status, 401);
});

test("a code goes only to Claude's callbacks, and only with PKCE and the right verifier", async () => {
  const { kit } = await server();
  const elsewhere = await ask(kit, "/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_name: "Claude", redirect_uris: ["https://evil.test/callback"] }),
  });
  assert.equal(elsewhere.status, 400);
  const { clientId, request } = await signIn(kit);
  // A link that names a redirect the client does not have is a page, never a redirect there.
  const bad = await ask(kit, `/authorize?${new URLSearchParams({ ...request, redirect_uri: "https://evil.test/callback" })}`);
  assert.equal(bad.status, 400);
  assert.equal(bad.headers.get("location"), null);
  const plain = await ask(kit, `/authorize?${new URLSearchParams({ ...request, code_challenge_method: "plain" })}`);
  assert.equal(plain.status, 302);
  assert.match(plain.headers.get("location") ?? "", /error=invalid_request/);
  const other = await ask(kit, `/authorize?${new URLSearchParams({ ...request, resource: "https://other.test/mcp" })}`);
  assert.match(other.headers.get("location") ?? "", /error=invalid_target/);

  await new Promise((resolve) => setTimeout(resolve, 0));
  const signed = await post(kit, "/authorize", { ...request, login_password: PASSWORD, totp_code: code() });
  // The code that signed in a moment ago is spent for its window.
  assert.equal(signed.status, 401);
  assert.equal(clientId.length > 0, true);
});

test("wrong attempts lock the address they come from, and not the owner", async () => {
  const { kit, logs } = await server();
  const { request } = await signIn(kit);
  for (let attempt = 0; attempt < 5; attempt++) {
    const refused = await post(kit, "/authorize", { ...request, login_password: "wrong password!", totp_code: "000000" }, "198.51.100.9");
    assert.equal(refused.status, 401);
    assert.match(await refused.text(), /That didn&#39;t work/);
  }
  assert.ok(logs.some((line) => /login refused \(wrong password, wrong code\) from 198\.51\.100\.9/.test(line)));
  // Locked now: even the right password is refused from there, with the same words.
  const locked = await post(kit, "/authorize", { ...request, login_password: PASSWORD, totp_code: "000000" }, "198.51.100.9");
  assert.equal(locked.status, 401);
  assert.ok(logs.some((line) => /address locked out/.test(line)));
  // Nothing the stranger did counts against the tally that locks everyone.
  assert.ok(!logs.some((line) => /\(locked out\)/.test(line)));
});

test("a script cannot reach past the functions it was given", async () => {
  const api = { things: { get: async () => "ok" } };
  const inside = await sandbox.run("return [typeof process, typeof require, typeof fetch, typeof globalThis.Deno].join()", api);
  assert.equal(inside.result, "undefined,undefined,undefined,undefined");
  // The door the namespaces call through is not a global: a script has the functions it was given and no other way to the parent.
  const door = await sandbox.run("return [typeof __call, Object.keys(things).join()].join()", api);
  assert.equal(door.result, "undefined,get");
  const loop = await sandbox.run("while (true) {}", api, { timeoutMs: 300 });
  assert.deepEqual([loop.ok, loop.error], [false, "The script ran out of time"]);
  const many = await sandbox.run("for (let i = 0; i < 5; i++) await things.get(i); return 1", api, { maxCalls: 3 });
  assert.equal(many.ok, false);
  assert.match(many.error ?? "", /may make 3 calls/);
  const big = await sandbox.run('return "x".repeat(5000)', api, { maxResultBytes: 1000 });
  assert.match(big.error ?? "", /over the limit of 1000/);
  const env = await sandbox.run("return 1", { things: { get: async () => process.env.HOME ?? "" } });
  assert.equal(env.result, 1);
});

test("a function that throws, as a check of its arguments does, is a refusal the script sees, and the server lives", async () => {
  const uncaught: unknown[] = [];
  const note = (error: unknown) => uncaught.push(error);
  process.on("uncaughtException", note);
  try {
    const api = {
      things: {
        // Throws before it returns a promise.
        get: ((address: unknown) => {
          if (typeof address !== "string" || !address.startsWith("/")) throw new Error("An address starts with one slash");
          return Promise.resolve("ok");
        }) as (...args: unknown[]) => Promise<unknown>,
      },
    };
    const caught = await sandbox.run('try { await things.get("runs") } catch (error) { return error.message }', api);
    assert.deepEqual([caught.ok, caught.result], [true, "An address starts with one slash"]);
    assert.deepEqual(caught.calls, [{ call: 'things.get("runs")', ok: false }]);
    const thrown = await sandbox.run('return await things.get("runs")', api);
    assert.equal(thrown.ok, false);
    assert.match(thrown.error ?? "", /An address starts with one slash/);
    const fine = await sandbox.run('return await things.get("/runs")', api);
    assert.equal(fine.result, "ok");
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.deepEqual(uncaught, []);
  } finally {
    process.off("uncaughtException", note);
  }
});

test("a server that would start without a check in front of its address does not start", async () => {
  const { assertEnforced } = await import("../src/index.js");
  const { createServer } = await import("node:http");
  const open = createServer((_request, response) => response.end("{}")).listen(0, "127.0.0.1");
  await new Promise((resolve) => open.once("listening", resolve));
  const { port } = open.address() as { port: number };
  await assert.rejects(assertEnforced(`http://127.0.0.1:${port}/mcp`, "kit.test"), /must answer 401/);
  open.close();
  const { kit } = await server();
  // Over a real socket, where the listener's own Request and Response classes are in play: the
  // guard passes, a request without a token is refused, and one with a token is served.
  const { tokens } = await signIn(kit);
  const real = await kit.start({ port: 18931, hostname: "127.0.0.1" });
  const call = (authorization?: string) =>
    fetch("http://127.0.0.1:18931/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(authorization ? { authorization } : {}) },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } } }),
    });
  assert.equal((await call()).status, 401);
  assert.equal((await call("Bearer made-up")).status, 401);
  assert.equal((await call(`Bearer ${tokens.access_token}`)).status, 200);
  real.close();
});

test("a server's icon is answered without a sign-in, named to a client, and opens nothing else", async () => {
  const folder = mkdtempSync(join(tmpdir(), "mcp-kit-"));
  const body = new Uint8Array([137, 80, 78, 71]);
  const kit = await createKitServer({
    name: "things",
    title: "Things",
    version: "0.0.1",
    publicUrl: PUBLIC,
    storePath: join(folder, "sign-ins.json"),
    password: PASSWORD,
    totpSecret: TOTP,
    readOnly: false,
    tools: table,
    icons: [{ path: "/icon-192.png", type: "image/png", sizes: ["192x192"], body }],
    log: () => {},
  });
  const picture = await ask(kit, "/icon-192.png");
  assert.equal(picture.status, 200);
  assert.equal(picture.headers.get("content-type"), "image/png");
  assert.equal(picture.headers.get("access-control-allow-origin"), null);
  assert.deepEqual(new Uint8Array(await picture.arrayBuffer()), body);
  assert.equal((await ask(kit, "/icon-192.png", { method: "POST" })).status, 404);
  const welcome = await ask(kit, "/");
  assert.match(await welcome.text(), /<img src="\/icon-192\.png"/);
  assert.match(welcome.headers.get("content-security-policy") ?? "", /img-src 'self'/);
  // The old refusal holds with an icon set: the MCP address still wants a token.
  const refused = await ask(kit, "/mcp", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  assert.equal(refused.status, 401);
  const { tokens } = await signIn(kit);
  const client = await connect(kit, tokens.access_token);
  assert.deepEqual(client.getServerVersion()?.icons, [{ src: `${PUBLIC}/icon-192.png`, mimeType: "image/png", sizes: ["192x192"] }]);
  await client.close();
  // A path that could stand in front of one of the sign-in's addresses is not an icon's.
  await assert.rejects(
    createKitServer({
      name: "things", title: "Things", version: "0.0.1", publicUrl: PUBLIC, storePath: join(folder, "other.json"),
      password: PASSWORD, totpSecret: TOTP, readOnly: false, tools: table,
      icons: [{ path: "/token", type: "image/png", body }],
    }),
    /icon's path/,
  );
});

test("a tool's answer can be a picture with its text, and data that only looks like one stays data", () => {
  const blocks = [
    { type: "text" as const, text: "One picture." },
    { type: "image" as const, data: "iVBORw==", mimeType: "image/png" },
  ];
  assert.deepEqual(toolResult(toolContent(blocks)), { content: blocks });
  // What a tool read from elsewhere and passes on cannot make itself content: it has no way to carry the mark.
  const lookalike = JSON.parse(JSON.stringify({ ...toolContent(blocks) })) as Record<string, unknown>;
  const answer = toolResult(lookalike);
  assert.equal(answer.content.length, 1);
  assert.equal(answer.content[0]?.type, "text");
});
