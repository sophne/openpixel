// The device-code approval page. Everything shown is set with textContent: nothing from the server or the address
// bar is ever parsed as HTML. Requests go to this same origin only, with the session cookie.
'use strict';
(function () {
  const $ = (id) => document.getElementById(id);
  const say = (text) => { $('message').textContent = text; };
  const show = (id) => { for (const f of ['signin', 'totp', 'approve']) $(f).hidden = f !== id; };
  const api = async (path, body) => {
    const res = await fetch('/api/auth' + path, {
      method: body === undefined ? 'GET' : 'POST',
      credentials: 'same-origin',
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    let data = null;
    try { data = await res.json(); } catch { /* empty */ }
    return { ok: res.ok, status: res.status, data };
  };
  const errorOf = (r) => (r.data && (r.data.message || r.data.error_description || r.data.error)) || 'Something went wrong (' + r.status + ').';

  $('server').textContent = location.host;
  const code = new URLSearchParams(location.search).get('user_code') || '';
  $('approve').elements.code.value = code.slice(0, 32);

  async function refresh() {
    const r = await api('/get-session');
    if (r.ok && r.data && r.data.user) {
      $('who').textContent = 'Signed in as ' + r.data.user.email + '.';
      show('approve');
    } else {
      show('signin');
    }
  }

  $('signin').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.currentTarget.elements;
    const r = await api('/sign-in/email', { email: f.email.value, password: f.password.value });
    if (!r.ok) { say(errorOf(r)); return; }
    say('');
    if (r.data && r.data.twoFactorRedirect) { show('totp'); return; }
    await refresh();
  });

  $('totp').addEventListener('submit', async (e) => {
    e.preventDefault();
    const r = await api('/two-factor/verify-totp', { code: e.currentTarget.elements.code.value });
    if (!r.ok) { say(errorOf(r)); return; }
    say('');
    await refresh();
  });

  $('approve').addEventListener('submit', async (e) => {
    e.preventDefault();
    const userCode = e.currentTarget.elements.code.value.trim();
    const decision = e.submitter && e.submitter.value === 'deny' ? 'deny' : 'approve';
    // Looking the code up while signed in claims it for this session; only then can it be approved or denied.
    const check = await api('/device?user_code=' + encodeURIComponent(userCode));
    if (!check.ok) { say(errorOf(check)); return; }
    const r = await api('/device/' + decision, { userCode });
    if (!r.ok) { say(errorOf(r)); return; }
    show(null);
    say(decision === 'approve' ? 'Done. You can go back to the OpenPixel app.' : 'Denied. The app was not signed in.');
  });

  refresh();
})();
