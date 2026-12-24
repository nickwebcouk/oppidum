// Core-owned display shell. The Big Screen board itself runs in a sandboxed
// iframe (opaque origin) and never gains access to this origin's localStorage,
// cookies or the main Oppidum session token.

export const DISPLAY_SHELL_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="theme-color" content="#131B2E" />
<title>Oppidum display</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  html, body { margin: 0; height: 100%; background: #131B2E; color: #F7F0E1; font-family: ui-rounded, "Nunito Sans", system-ui, sans-serif; }
  body { overflow: hidden; }
  #stage { position: fixed; inset: 0; display: flex; align-items: center; justify-content: center; padding: 24px; }
  #display-frame { position: absolute; inset: 0; width: 100%; height: 100%; border: 0; background: #131B2E; display: none; }
  #pairing { width: min(620px, 100%); background: #1B2740; border: 1px solid rgba(247,240,225,.14); border-radius: 28px; padding: clamp(22px, 4vw, 42px); box-shadow: 0 30px 80px rgba(0,0,0,.35); text-align: center; }
  #pairing .mark { width: 58px; height: 58px; margin: 0 auto 12px; border-radius: 18px; background: #FFD25A; color: #1C2742; display: grid; place-items: center; font-weight: 900; font-size: 26px; }
  #pairing h1 { margin: 0 0 8px; font-size: clamp(1.5rem, 3vw, 2rem); letter-spacing: -.02em; }
  #pairing p { margin: 8px auto; max-width: 470px; color: #C7CEDB; line-height: 1.5; }
  #pairing .code { display: inline-block; margin: 18px 0 8px; padding: 14px 26px; border-radius: 18px; background: #131B2E; border: 2px dashed #FFD25A; color: #FFD25A; font-size: clamp(2rem, 6vw, 3.4rem); font-weight: 900; letter-spacing: .12em; font-variant-numeric: tabular-nums; }
  #pairing .status { min-height: 1.5em; font-weight: 700; color: #F7F0E1; }
  #pairing .hint { font-size: .92rem; color: #9AA6BA; margin-top: 14px; }
  #pairing .err { color: #FFB4A8; }
  body.live #pairing { display: none; }
  body.live #display-frame { display: block; }
</style>
</head>
<body>
<div id="stage">
  <iframe id="display-frame" title="Oppidum display" sandbox="allow-scripts" referrerpolicy="no-referrer"></iframe>
  <div id="pairing" role="dialog" aria-live="polite" aria-label="Pair this display">
    <div class="mark" aria-hidden="true">O</div>
    <h1>Pair this display</h1>
    <p>Open this page on your TV or big screen. In Oppidum, an admin goes to <strong>Admin → Displays</strong>, approves this code and chooses whether it shows the household view or a member’s view. To add another screen to an existing display, open its slug link such as <code>/display/kitchen</code>.</p>
    <div class="code" id="pair-code">····-····</div>
    <div class="status" id="pair-status">Starting pairing…</div>
    <p class="hint" id="pair-hint"></p>
  </div>
</div>
<script src="/display/shell.js" defer></script>
</body>
</html>
`;

export const DISPLAY_SHELL_JS = `(() => {
  const $ = (id) => document.getElementById(id);
  const frame = $('display-frame');
  const codeEl = $('pair-code');
  const statusEl = $('pair-status');
  const hintEl = $('pair-hint');
  const tokenKey = 'oppidum_display_token_bigscreen';
  const entryUrl = '/display/app/index.html';
  let pollTimer = null;
  let pollBusy = false;
  let currentToken = null;

  const slug = (() => {
    const path = location.pathname.replace(/\\/+$/, '');
    if (path === '/display' || path === '') return '';
    const displayMatch = /^\\/display\\/([^/]+)$/.exec(path);
    if (displayMatch) {
      const raw = displayMatch[1];
      if (raw === 'app' || raw === 'shell.js') return '';
      try { return decodeURIComponent(raw).toLowerCase(); } catch { return ''; }
    }
    const rootMatch = /^\\/([^/]+)$/.exec(path);
    if (rootMatch) {
      try { return decodeURIComponent(rootMatch[1]).toLowerCase(); } catch { return ''; }
    }
    return '';
  })();
  const pendingKey = 'oppidum_display_pending' + (slug ? ':' + slug : '');

  async function api(path, opts = {}) {
    try {
      const res = await fetch(path, {
        method: opts.method || 'GET',
        headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
        cache: 'no-store',
      });
      const data = await res.json().catch(() => ({}));
      return { ok: res.ok, status: res.status, data };
    } catch {
      return { ok: false, status: 0, data: { error: 'Network unavailable.' } };
    }
  }

  function readPending() {
    try { return JSON.parse(localStorage.getItem(pendingKey) || 'null'); } catch { return null; }
  }
  function writePending(v) {
    try { v ? localStorage.setItem(pendingKey, JSON.stringify(v)) : localStorage.removeItem(pendingKey); } catch {}
  }
  function readToken() {
    try { return localStorage.getItem(tokenKey); } catch { return null; }
  }
  function writeToken(token) {
    try { token ? localStorage.setItem(tokenKey, token) : localStorage.removeItem(tokenKey); } catch {}
  }

  function showPairing() {
    document.body.classList.remove('live');
    frame.removeAttribute('src');
    currentToken = null;
  }

  function stopPolling() {
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    pollBusy = false;
  }

  async function startPairing() {
    stopPolling();
    showPairing();
    codeEl.textContent = '····-····';
    statusEl.className = 'status';
    statusEl.textContent = slug ? 'Asking to add this screen to ' + slug + '…' : 'Asking for a pairing code…';
    hintEl.textContent = '';
    const res = await api('/api/display/pair/start', { method: 'POST', body: slug ? { slug } : {} });
    if (!res.ok) {
      statusEl.className = 'status err';
      statusEl.textContent = res.data.error || 'Could not start pairing. Retrying soon…';
      hintEl.textContent = '';
      if (res.status === 404 || res.status === 400) return;
      setTimeout(() => { if (!document.body.classList.contains('live')) void startPairing(); }, 8000);
      return;
    }
    const pending = {
      pairing_id: res.data.pairing_id,
      poll_token: res.data.poll_token,
      code: res.data.code,
      expires_at: res.data.expires_at,
      target: res.data.target || null,
    };
    writePending(pending);
    showPending(pending);
    pollTimer = setInterval(() => void pollOnce(), 2500);
  }

  function showPending(pending) {
    codeEl.textContent = pending.code;
    statusEl.className = 'status';
    if (pending.target) {
      statusEl.textContent = 'Waiting for an admin to approve this screen for ' + pending.target.name + '…';
      hintEl.textContent = 'Approve this request in Oppidum under Admin → Displays for ' + pending.target.name + '.';
    } else {
      statusEl.textContent = 'Waiting for an admin to approve…';
      hintEl.textContent = 'Approve this code in Oppidum under Admin → Displays.';
    }
  }

  async function pollOnce() {
    if (pollBusy) return;
    const pending = readPending();
    if (!pending) { stopPolling(); return; }
    if (new Date(pending.expires_at).getTime() <= Date.now()) {
      writePending(null);
      void startPairing();
      return;
    }
    pollBusy = true;
    const res = await api('/api/display/pair/poll', { method: 'POST', body: { pairing_id: pending.pairing_id, poll_token: pending.poll_token } });
    pollBusy = false;
    if (res.ok && res.data.status === 'approved' && res.data.token) {
      stopPolling();
      writePending(null);
      writeToken(res.data.token);
      statusEl.textContent = 'Paired — opening display…';
      setTimeout(() => launchDisplay(res.data.token), 350);
      return;
    }
    if (!res.ok && res.status >= 400 && res.status !== 429) {
      writePending(null);
      void startPairing();
    }
  }

  function sendInit() {
    if (!frame.contentWindow || !currentToken) return;
    frame.contentWindow.postMessage({
      type: 'oppidum-display-init',
      token: currentToken,
      api_base: location.origin,
    }, '*');
  }

  function launchDisplay(token) {
    currentToken = token;
    document.body.classList.add('live');
    frame.onload = () => sendInit();
    frame.src = entryUrl;
    setTimeout(sendInit, 600);
  }

  async function verifyAndLaunch(token) {
    const res = await api('/api/display/me', { headers: { Authorization: 'Bearer ' + token } });
    if (res.ok) {
      if (slug && res.data && res.data.display && res.data.display.slug && res.data.display.slug !== slug) return false;
      launchDisplay(token);
      return true;
    }
    if (res.status === 401 || res.status === 403) {
      writeToken(null);
      return false;
    }
    // Network error: keep the token and let the display retry.
    launchDisplay(token);
    return true;
  }

  window.addEventListener('message', (ev) => {
    if (!frame.contentWindow || ev.source !== frame.contentWindow) return;
    const data = ev.data;
    if (!data || typeof data !== 'object') return;
    if (data.type === 'oppidum-display-ready') {
      sendInit();
    } else if (data.type === 'oppidum-display-auth-error') {
      writeToken(null);
      void tryDemoDisplay().then((handled) => { if (!handled) void startPairing(); });
    }
  });

  async function tryDemoDisplay() {
    const res = await api('/api/demo/display');
    if (res.status === 404) return false;
    stopPolling();
    showPairing();
    codeEl.textContent = 'DEMO';
    hintEl.textContent = '';
    if (res.ok && res.data && res.data.token) {
      statusEl.className = 'status';
      statusEl.textContent = 'Opening the demo Big Screen…';
      writePending(null);
      writeToken(res.data.token);
      launchDisplay(res.data.token);
      return true;
    }
    statusEl.className = res.status === 503 ? 'status' : 'status err';
    statusEl.textContent = res.data.error || 'Could not open the demo Big Screen. Retrying…';
    setTimeout(() => { if (!document.body.classList.contains('live')) void bootDisplay(); }, 4000);
    return true;
  }

  async function bootDisplay() {
    if (await tryDemoDisplay()) return;
    // Resume an unexpired pairing from before a reload.
    const pending = readPending();
    if (pending && new Date(pending.expires_at).getTime() > Date.now()) {
      showPairing();
      showPending(pending);
      pollTimer = setInterval(() => void pollOnce(), 2500);
      return;
    }
    writePending(null);
    const token = readToken();
    if (token && (await verifyAndLaunch(token))) return;
    await startPairing();
  }

  void bootDisplay();
})();
`;
