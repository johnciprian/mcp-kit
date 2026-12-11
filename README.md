# mcp-kit

What a self-hosted MCP server needs besides its tools: a sign-in of its own, a table of tools classed read or write, a guard at start-up, and code mode with a sandbox. A new server is then its tools and nothing else.

It started as the parts of a mail server that had nothing to do with mail, rebuilt on version 2 of the MCP TypeScript SDK (`@modelcontextprotocol/server`), which serves the 2026-07-28 revision of MCP: stateless, one server per request.

## What is in it

| Part | What it does |
|---|---|
| **The frame** (`createKitServer`) | One handler: the sign-in's addresses, a welcome page, `/health`, the server's icons when it has any (`icons`), and `/mcp` behind the bearer check. Stateless: a restart or a second copy loses nothing. No CORS header leaves it, and a request for another host is refused. |
| **The sign-in** (`src/signin`) | Its own OAuth 2.1 authorization server, because a connector on claude.ai needs one and the SDK has none. A login page with a password and a six-digit code from an authenticator app. Two lockouts: per address for any wrong attempt, and for everyone only after attempts that had the password right. Codes go only to Claude's callbacks, only with PKCE. Tokens are kept as hashes in one file, refresh tokens rotate, a reused one ends the sign-in, and revoking either token ends it too. A client may register, or name itself by the address of its metadata document on claude.ai or claude.com. |
| **The tool table** (`tool`, `registerTools`) | Every tool is classed `read` or `write` in one table. A tool answers with data, or with `toolContent` when the answer is a picture. A read-only server does not register its write tools. A client shows the classes apart, so reads can be allowed and writes asked about each time. |
| **The start-up guard** (`assertEnforced`, inside `start`) | After it listens, the server sends itself a request without a token and stops unless it is refused with 401. It has already caught one real hole while this library was written (see `serve.ts`). |
| **Code mode** (`codeModeTools`) | Two tools in place of many: `<prefix>_search` finds what the server can tell, `<prefix>_execute` runs a short script against it. Not part of MCP: to a client they are two ordinary tools. Give it functions that only read. |
| **The sandbox** (`RemoteSandbox`, `ProcessSandbox`) | A script runs in QuickJS (quickjs-ng, WebAssembly), in a process of its own that is started with an empty environment for that one script. The script has no network, no files and no modules. Each call it makes is a message to the server's process, which holds the key, checks the name against the table, counts and logs it. Limits: 30 seconds, 128 MB, 50 calls, 256 KB of result. `RemoteSandbox` runs it in the sandbox server, a container of its own that every server on a machine shares (below); `ProcessSandbox` runs it inside the server's own container, which is for tests and for a server that holds nothing. `Sandbox` is an interface, so the engine can be replaced. |

## A server in thirty lines

```ts
import { codeModeTools, createKitServer, RemoteSandbox, tool } from "@johnciprian/mcp-kit";
import { z } from "zod";

const kit = await createKitServer({
  name: "things",
  title: "Things",
  version: "1.0.0",
  publicUrl: process.env.MCP_PUBLIC_URL!, // https://things-mcp.example.dev
  storePath: "/data/sign-ins.json",
  password: process.env.MCP_AUTH_PASSWORD!,
  totpSecret: process.env.MCP_AUTH_TOTP_SECRET!,
  readOnly: process.env.MCP_READ_ONLY === "true",
  tools: [
    ...codeModeTools({
      prefix: "things",
      subject: "the list of things",
      usage: 'Call `await things.get(path)`.',
      api: { things: { get: async (path) => read(String(path)) } },
      catalog: [{ name: "GET /things", summary: "Every thing with its state." }],
      sandbox: new RemoteSandbox({ host: "mcp-sandbox" }),
    }),
    tool({
      name: "things_close",
      title: "Close a thing",
      description: "Closes one thing by its id.",
      class: "write",
      input: z.object({ id: z.number().int() }),
      run: async ({ id }) => close(id),
    }),
  ],
});
await kit.start({ port: 8030, hostname: "0.0.0.0" });
```

The server runs on Node 22 or newer. The two login secrets are made with `node scripts/new-login.mjs "Things"`, by the server's owner, in their own terminal.

A server names the library by a commit of this repository, so that it changes only when the server says so:

```json
"@johnciprian/mcp-kit": "github:johnciprian/mcp-kit#<commit>"
```

## Rules for a server built on it

- Every tool is in the table with its class, and a test asserts it (`toolClasses`).
- Functions given to code mode only read. Anything that changes something is a named `write` tool.
- A tool's error says what a model can do about it.
- The process listens inside a container and publishes no port; a tunnel reaches it by the container's name.
- The sign-ins file is on a volume. Deleting it signs every client out.

## Who is signed in

A sign-in lasts ninety days at most, however often it is refreshed. A server started with a new password or a new authenticator secret ends every sign-in the old ones let in. A login that succeeds is a line in the log, and `onSignIn` is told, for a server that tells its owner.

Give the server `adminSocket: "/tmp/mcp-admin.sock"` and the owner sees and ends sign-ins where the server runs, as the server's user. The socket is a file with mode 0600; no address of the server leads to it.

```bash
docker exec <container> node node_modules/@johnciprian/mcp-kit/dist/cli/sign-ins.js list --socket /tmp/mcp-admin.sock
docker exec <container> node node_modules/@johnciprian/mcp-kit/dist/cli/sign-ins.js end <id> --socket /tmp/mcp-admin.sock
docker exec <container> node node_modules/@johnciprian/mcp-kit/dist/cli/sign-ins.js end-all --socket /tmp/mcp-admin.sock
```

## The sandbox server

A process of a server's own user can read that server's environment and files, whatever it was started with. So a script that got out of the engine must not be in the server's container at all. `sandbox/compose.yml` starts one sandbox server for the machine: a container with no secret, no volume, a network that leads nowhere, a read-only file system, no capability, and limits of memory and processes. Every script still gets a process of its own, so servers do not wait for each other; `SANDBOX_MAX_RUNNING` (8) says how many run at once for all of them together.

```bash
docker compose -f sandbox/compose.yml up -d --build      # once on the machine, from a checkout of this repository
```

A server joins the network `mcp-sandbox` as an external one and uses `new RemoteSandbox({ host: "mcp-sandbox" })`. What sharing means: a script that got out would be beside the scripts of the other servers and could see what they read at that moment, never a key or a sign-in, because the sandbox has none.

## Limits

A request to the sign-in's addresses is refused past 16 KB, before it is read. Give a server's container a memory limit and a limit of processes as well.

## Working on it

```bash
npm install
npm test        # the whole sign-in, a real MCP client, the sandbox, the guard over a real socket
npm run typecheck
```

Not in it yet: a served skill, a wait as an MCP task, and the "front door" setting for a gateway. They come when a server needs them.
