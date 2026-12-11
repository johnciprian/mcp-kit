/** The login page. No script, no frame, no load from elsewhere. */

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export const PAGE_HEADERS: Record<string, string> = {
  "content-type": "text/html; charset=utf-8",
  // form-action is left out on purpose: browsers apply it to the redirect after a successful POST,
  // which goes to the client's callback on another origin.
  "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
  "x-frame-options": "DENY",
  "referrer-policy": "no-referrer",
  "cache-control": "no-store",
};

const STYLE = `body { font: 16px/1.5 system-ui, sans-serif; max-width: 26rem; margin: 2rem auto; padding: 0 1rem; color: #1b1f24; }
label { display: block; margin-top: 1rem; font-weight: 600; }
input[type=password], input[type=text] { width: 100%; box-sizing: border-box; font-size: 1.1rem; padding: .5rem; margin-top: .25rem; }
button { margin-top: 1.5rem; width: 100%; font-size: 1.1rem; padding: .6rem; }
.grant { background: #f3f5f8; padding: .75rem 1rem; border-radius: 6px; }
.error { color: #a1260d; font-weight: 600; }
.hint { margin: .3rem 0 0; font-size: .9rem; color: #57606a; }
code { background: #f3f5f8; padding: .1rem .3rem; border-radius: 4px; }`;

export function loginPage(input: {
  /** The server's name, such as "AI Factory". */
  title: string;
  /** Who asks, as the client names itself. */
  client: string;
  /** The host the code goes back to. */
  returnsTo: string;
  /** What signing in lets the client do, as the end of the sentence "If you sign in, it can ...". */
  grants: string;
  /** The request's own fields, sent back with the form. */
  hidden: Record<string, string | undefined>;
  error?: string;
}): string {
  const fields = Object.entries(input.hidden)
    .filter((entry): entry is [string, string] => entry[1] !== undefined)
    .map(([name, value]) => `<input type="hidden" name="${escapeHtml(name)}" value="${escapeHtml(value)}">`)
    .join("\n");
  const title = escapeHtml(input.title);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sign in to ${title}</title>
<style>
${STYLE}
</style>
</head>
<body>
<h1>Sign in to ${title}</h1>
<p class="grant"><strong>${escapeHtml(input.client)}</strong> (returning to ${escapeHtml(input.returnsTo)}) is asking for access. If you sign in, it can ${escapeHtml(input.grants)}</p>
${input.error === undefined ? "" : `<p class="error" role="alert">${escapeHtml(input.error)}</p>`}
<form method="post" action="">
${fields}
<label for="login_password">Password</label>
<input id="login_password" name="login_password" type="password" autocomplete="current-password" aria-describedby="login_password_hint" required>
<p class="hint" id="login_password_hint">The login password created when this server was set up.</p>
<label for="totp_code">Code from your authenticator app</label>
<input id="totp_code" name="totp_code" type="text" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" aria-describedby="totp_code_hint" required>
<p class="hint" id="totp_code_hint">The six-digit code shown for ${title}. It changes every 30 seconds.</p>
<button type="submit">Sign in</button>
</form>
</body>
</html>`;
}

/** What a browser sees at the server's own address: that it is up, and how to add it in Claude. */
export function welcomePage(input: { title: string; connectorUrl: string; icon?: string }): string {
  const title = escapeHtml(input.title);
  const icon = input.icon === undefined ? undefined : escapeHtml(input.icon);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
${icon === undefined ? "" : `<link rel="icon" href="${icon}">`}
<style>
${STYLE}
img { width: 56px; height: 56px; border-radius: 13px; }
</style>
</head>
<body>
${icon === undefined ? "" : `<img src="${icon}" alt="">`}
<h1>${title} is running</h1>
<p>This is an MCP server. To use it, add it in Claude:</p>
<ol>
<li>Open Settings, then Connectors.</li>
<li>Choose Add custom connector and paste <code>${escapeHtml(input.connectorUrl)}</code></li>
<li>Choose Connect, and sign in with the login password and a code from your authenticator app.</li>
</ol>
</body>
</html>`;
}
