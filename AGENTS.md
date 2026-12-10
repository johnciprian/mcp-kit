# Working on mcp-kit

This library is the security boundary of every MCP server built on it. Read `README.md` first.

- **The sign-in changes only with a test** that shows the new behaviour and that the old refusals still hold. `test/server.test.ts` goes through the whole flow as a connector does.
- **Never tell a refusal from an answer by `instanceof Response`.** The listener replaces the global `Response` class. Use a field, as `serve.ts` does.
- **No CORS header, no secret in a log, no token or code stored unhashed.**
- **A script's only way out is a function in the table**, looked up as an own property. Do not give the sandbox's process an environment, and do not add a global to the engine that reaches the host.
- **The start-up guard stays.** A server that cannot prove its address refuses a request without a token does not run.
- **`dist` is committed.** A server installs this library from GitHub, and a package manager does not build a library it gets that way. After changing `src`, run `npm run build` and commit `dist` with it; CI fails when the two differ.
- Names follow the ones in use. Comments say why, in plain words.
- When how a server is built or deployed changes, change the `mcp-server` skill in `johnciprian/claude-skills` (plugin `homelab`) too.
