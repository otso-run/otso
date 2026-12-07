/**
 * The owner's account page: sign in with a passkey, approve an app's request, and manage
 * passkeys and access tokens. One HTML page, one script and one stylesheet, with no build
 * step and nothing loaded from elsewhere. Everything shown is set as text, never as markup.
 */
const escape = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export const ACCOUNT_CSP = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

export function accountPage(name: string): string {
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>Account · ${escape(name)}</title>
<link rel="stylesheet" href="/auth/account.css">
</head>
<body>
<main>
<p class="site"><a href="/">${escape(name)}</a></p>
<h1>Account</h1>
<p id="error" role="alert" hidden></p>
<p id="status" role="status" aria-live="polite">Loading…</p>
<div id="app"></div>
<noscript><p>This page needs JavaScript to use a passkey.</p></noscript>
</main>
<script src="/auth/account.js"></script>
</body>
</html>`;
}

export const ACCOUNT_CSS = `
:root { color-scheme: light dark; --text: #1a1a1a; --muted: #5f6368; --line: #d9d9d9; --bg: #fff; --accent: #1a4fd6; --danger: #b3261e; }
@media (prefers-color-scheme: dark) { :root { --text: #eee; --muted: #a0a4ab; --line: #3a3d42; --bg: #16181c; --accent: #8ab4f8; --danger: #f2b8b5; } }
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--text); font: 16px/1.5 system-ui, sans-serif; }
main { max-width: 36rem; margin: 0 auto; padding: 2rem 1rem 4rem; }
h1 { font-size: 1.6rem; margin: .25rem 0 1rem; }
h2 { font-size: 1.1rem; margin: 2rem 0 .5rem; }
a { color: var(--accent); }
.site { margin: 0; color: var(--muted); }
#status { color: var(--muted); min-height: 1.5em; }
#error { color: var(--danger); border: 1px solid var(--danger); border-radius: .5rem; padding: .5rem .75rem; }
ul { list-style: none; padding: 0; margin: 0; border-top: 1px solid var(--line); }
li { display: flex; gap: .75rem; align-items: center; justify-content: space-between; padding: .6rem 0; border-bottom: 1px solid var(--line); }
li small, p small, label small { display: block; color: var(--muted); overflow-wrap: anywhere; }
button { font: inherit; padding: .45rem .9rem; border-radius: .5rem; border: 1px solid var(--line); background: transparent; color: inherit; cursor: pointer; }
button.primary { background: var(--accent); border-color: var(--accent); color: var(--bg); }
button:disabled { opacity: .5; cursor: default; }
input[type=text], input[type=password] { font: inherit; width: 100%; padding: .45rem .6rem; border-radius: .5rem; border: 1px solid var(--line); background: transparent; color: inherit; margin: .25rem 0 .75rem; }
label { display: block; margin: .25rem 0; }
label.check { display: flex; gap: .5rem; align-items: baseline; }
code { display: block; overflow-wrap: anywhere; padding: .6rem; border: 1px solid var(--line); border-radius: .5rem; margin: .5rem 0; }
.row { display: flex; gap: .75rem; flex-wrap: wrap; align-items: center; margin-top: .75rem; }
`;

/** Runs in the browser. Kept as plain JavaScript so the page needs no build step. */
export const ACCOUNT_JS = `
(() => {
  'use strict';
  const SCOPES = { profile: 'See your name and photo', read: 'Read your posts, including drafts', create: 'Publish new posts', draft: 'Save drafts', update: 'Edit your posts', delete: 'Delete your posts', media: 'Upload photos and files' };
  const app = document.getElementById('app'), statusLine = document.getElementById('status'), errorLine = document.getElementById('error');
  const requestId = new URLSearchParams(location.search).get('request');
  const supported = typeof PublicKeyCredential !== 'undefined' && typeof PublicKeyCredential.parseRequestOptionsFromJSON === 'function' && typeof PublicKeyCredential.parseCreationOptionsFromJSON === 'function';
  let session = null, busy = false, newToken = '';

  function el(tag, props, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props || {})) {
      if (key === 'onclick') node.addEventListener('click', value);
      else if (key === 'class') node.className = value;
      else if (value === true) node.setAttribute(key, '');
      else if (value !== false && value != null) node.setAttribute(key, value);
    }
    for (const child of children) if (child != null) node.append(child);
    return node;
  }
  const date = ms => new Date(ms).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  function say(text) { statusLine.textContent = text || ''; }
  function fail(text) { errorLine.textContent = text || ''; errorLine.hidden = !text; }

  async function api(path, body) {
    const response = await fetch(path, { method: body === undefined ? 'GET' : 'POST', credentials: 'same-origin', cache: 'no-store', headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    if (!response.ok) {
      if (path.startsWith('/auth/request?')) throw new Error('This request from an app has expired or is not valid. Go back to the app and start again.');
      if (response.status === 401) throw new Error('Your sign-in has expired. Sign in again to continue.');
      if (response.status === 429) throw new Error('Too many attempts. Please wait before trying again.');
      if (response.status === 503) throw new Error('Account access is unavailable right now. Please try again later.');
      throw new Error('That could not be done. Reload the page and try again.');
    }
    return response.json();
  }
  async function run(action, done) {
    if (busy) return;
    busy = true; fail(''); say('Please wait…');
    for (const button of app.querySelectorAll('button')) button.disabled = true;
    try { await action(); await refresh(); say(done || ''); }
    catch (cause) {
      say('');
      fail(cause && cause.name === 'NotAllowedError' ? 'The passkey prompt was canceled or timed out. You can try again.' : cause && cause.name === 'Error' ? cause.message : 'The passkey could not be used. Please try again.');
      for (const button of app.querySelectorAll('button')) button.disabled = false;
    } finally { busy = false; }
  }

  async function signIn() {
    const challenge = await api('/auth/passkey/login/options', {});
    const credential = await navigator.credentials.get({ publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(challenge.options) });
    await api('/auth/passkey/login/verify', { id: challenge.id, response: credential.toJSON() });
  }
  async function addPasskey(setupToken) {
    const authorization = session && session.authenticated ? { csrf: session.csrf } : { setupToken };
    const challenge = await api('/auth/passkey/register/options', authorization);
    const credential = await navigator.credentials.create({ publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(challenge.options) });
    await api('/auth/passkey/register/verify', Object.assign({ id: challenge.id, response: credential.toJSON() }, authorization));
  }
  function scopeBoxes(scopes, checked) {
    return scopes.map(scope => el('label', { class: 'check' }, el('input', { type: 'checkbox', value: scope, checked: checked.includes(scope) }), el('span', null, SCOPES[scope] || scope, el('small', null, scope))));
  }
  const ticked = root => Array.from(root.querySelectorAll('input[type=checkbox]:checked'), box => box.value);

  function signedOut() {
    if (!supported) return [el('p', null, 'This browser cannot use passkeys. Try a current version of Safari, Chrome, Firefox or Edge.')];
    if (session.credentialCount > 0) return [
      requestId ? el('p', null, 'An app is asking for access. Sign in to see what it wants.') : null,
      el('button', { class: 'primary', onclick: () => run(signIn, 'You are signed in.') }, 'Sign in with a passkey')
    ];
    if (!session.setupAvailable) return [el('p', null, 'No passkey has been added yet, and setup is closed. Set a setup token in the server settings to add the first one.')];
    const token = el('input', { type: 'password', id: 'setup', autocomplete: 'off' });
    return [
      el('p', null, 'Add your first passkey. Enter the setup token from your server settings; it works once.'),
      el('label', { for: 'setup' }, 'Setup token'), token,
      el('button', { class: 'primary', onclick: () => run(() => addPasskey(token.value), 'Passkey added.') }, 'Add a passkey')
    ];
  }
  async function consent() {
    let request;
    try { request = await api('/auth/request?id=' + encodeURIComponent(requestId)); if (!request) throw new Error('This request from an app has expired or is not valid. Go back to the app and start again.'); }
    catch (cause) { fail(cause.message); return [el('p', null, el('a', { href: location.pathname }, 'Go to your account'))]; }
    const boxes = el('div', null, ...scopeBoxes(request.scope, request.scope));
    return [
      el('h2', null, 'An app wants access'),
      el('p', null, request.clientName || request.clientId, request.clientName ? el('small', null, request.clientId) : null, el('small', null, 'It will send you back to ' + request.redirectUri)),
      request.scope.length ? el('p', null, 'Untick anything you do not want it to do.') : el('p', null, 'It only wants to know who you are.'),
      boxes,
      el('div', { class: 'row' },
        el('button', { class: 'primary', onclick: () => run(async () => { const result = await api('/auth/consent', { id: requestId, scope: ticked(boxes), csrf: session.csrf }); location.assign(result.redirect); }) }, 'Allow'),
        el('a', { href: location.pathname }, 'Cancel'))
    ];
  }
  async function connect(connection) {
    const response = await fetch('/auth/connections', { method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: connection.id, action: 'connect', csrf: session.csrf }) });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || typeof result.redirect !== 'string' || !result.redirect.startsWith('https://')) throw new Error(result.message || connection.name + ' could not be reached. Please try again.');
    location.assign(result.redirect);
    await new Promise(() => {});
  }
  function connectionRow(connection) {
    const details = [];
    if (connection.connectedAt) details.push('Connected ' + date(connection.connectedAt));
    if (connection.lastUsedAt) details.push('last post ' + date(connection.lastUsedAt));
    if (connection.problem) details.push('Needs connecting again: ' + connection.problem);
    if (connection.note) details.push(connection.note);
    const known = connection.connected || connection.problem;
    return el('li', null,
      el('span', null, connection.name + (connection.account ? ' · ' + connection.account : ''), el('small', null, details.join(' · ') || 'Not connected')),
      el('span', { class: 'row' },
        connection.connected ? null : el('button', { class: 'primary', onclick: () => run(() => connect(connection)) }, connection.problem ? 'Reconnect' : 'Connect'),
        known ? el('button', { onclick: () => run(() => api('/auth/connections', { id: connection.id, action: 'disconnect', csrf: session.csrf }), connection.name + ' disconnected.') }, 'Disconnect') : null));
  }
  async function account() {
    const [tokens, credentials, connected] = await Promise.all([api('/auth/tokens'), api('/auth/credentials'), api('/auth/connections').catch(() => ({ connections: [] }))]);
    const name = el('input', { type: 'text', id: 'token-name', maxlength: '100' });
    const boxes = el('div', null, ...scopeBoxes(Object.keys(SCOPES), ['create', 'update', 'media']));
    return [
      el('h2', null, 'Passkeys'),
      el('ul', null, ...credentials.map(credential => el('li', null,
        el('span', null, credential.deviceType === 'multiDevice' ? 'Synced passkey' : 'Passkey on one device', el('small', null, 'Added ' + date(credential.createdAt))),
        el('button', { disabled: credentials.length < 2, onclick: () => run(() => api('/auth/credentials/remove', { id: credential.id, csrf: session.csrf }), 'Passkey removed.') }, 'Remove')))),
      supported ? el('div', { class: 'row' }, el('button', { onclick: () => run(() => addPasskey(), 'Passkey added.') }, 'Add another passkey')) : null,
      connected.connections.length ? el('h2', null, 'Connected accounts') : null,
      connected.connections.length ? el('ul', null, ...connected.connections.map(connectionRow)) : null,
      el('h2', null, 'Apps and tokens'),
      tokens.length ? el('ul', null, ...tokens.map(token => el('li', null,
        el('span', null, token.name || token.clientId, el('small', null, (token.scope || 'identity only') + ' · until ' + date(token.expiresAt))),
        el('button', { onclick: () => run(() => api('/auth/tokens/revoke', { id: token.id, csrf: session.csrf }), 'Access removed.') }, 'Remove')))) : el('p', null, 'Nothing has access yet.'),
      newToken ? el('div', null, el('p', null, 'Copy this token now. It is not shown again.'), el('code', null, newToken)) : null,
      el('h2', null, 'Make a token'),
      el('label', { for: 'token-name' }, 'Name'), name, boxes,
      el('div', { class: 'row' }, el('button', { onclick: () => run(async () => { newToken = (await api('/auth/tokens', { scope: ticked(boxes), name: name.value, csrf: session.csrf })).access_token; }, 'Token made.') }, 'Make token')),
      el('h2', null, 'This browser'),
      el('div', { class: 'row' }, el('button', { onclick: () => run(async () => { await api('/auth/logout', { csrf: session.csrf }); newToken = ''; }, 'You are signed out.') }, 'Sign out'))
    ];
  }
  async function refresh() {
    session = await api('/auth/session');
    const parts = !session.authenticated ? signedOut() : requestId ? await consent() : await account();
    app.replaceChildren(...parts.filter(Boolean));
  }
  // Back from signing in to another service: say how it went, once.
  const query = new URLSearchParams(location.search), outcome = query.get('result');
  let arrival = '';
  if (query.get('connection') && outcome) {
    if (outcome === 'connected') arrival = 'Connected.';
    else fail(query.get('message') || 'That account could not be connected.');
    history.replaceState(null, '', location.pathname);
  }
  refresh().then(() => say(arrival), cause => { say(''); fail(cause.message); });
})();
`;
