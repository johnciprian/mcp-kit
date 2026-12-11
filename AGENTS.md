# Working on mcp-kit

This library is the security boundary of every MCP server built on it. Read `README.md` first.

- **The sign-in changes only with a test** that shows the new behaviour and that the old refusals still hold. `test/server.test.ts` goes through the whole flow as a connector does.
- **Never tell a refusal from an answer by `instanceof Response`.** The listener replaces the global `Response` class. Use a field, as `serve.ts` does.
- **No CORS header, no secret in a log, no token or code stored unhashed.**
- **A script's only way out is a function in the table**, looked up as an own property. Do not give the sandbox's process an environment, and do not add a global to the engine that reaches the host.
- **The start-up guard stays.** A server that cannot prove its address refuses a request without a token does not run.
- **`dist` is committed.** A server installs this library from GitHub, and a package manager does not build a library it gets that way. After changing `src`, run `npm run build` and commit `dist` with it; CI fails when the two differ.
- Names follow the ones in use. Comments say why, in plain words.
- When how a server is built or deployed changes, change the README here: it is what someone building a server reads.

## This repository is public

Anyone can read every file, every commit and every commit message, for good. Write all of it for a stranger who wants to build a server of their own.

- **Nothing personal, anywhere.** No mail address, no person's or machine's name, no home or disk path, no host name or IP address of a real machine, no name of a private repository, no account or vault name. In examples use `example.com`, `mail.example.com`, `203.0.113.7`, "Things".
- **That covers commit messages, pull request texts, comments, test data and `dist`.**
- **A commit's author is public too.** The account that merges a pull request must keep its mail address private in GitHub's settings, or the merge commit carries it.
- **Nothing here depends on one person's set-up.** A default, a path or a name that only works on the owner's machine is a setting, with a neutral default. What one deployment needs (its tunnel, its secrets, its runner) is described in that deployment's own, private place, not here.
- **A change someone else's server would break on is said out loud**: in the README, and in the version (`package.json`), which goes up with every change of behaviour.
- `npm run check:public` looks for what it can see (mail addresses, home paths, addresses of real machines) and runs in CI. It cannot see a name: read the diff yourself before every push.
