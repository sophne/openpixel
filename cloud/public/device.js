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

  // "Continue with …" for each provider this server offers (its discovery says which). The provider sends the
  // browser back here, signed in, with the same code.
  const NAMES = { google: 'Google', apple: 'Apple', github: 'GitHub' };
  const wanted = new URLSearchParams(location.search).get('provider');
  fetch('/.well-known/openpixel-cloud').then((r) => r.json()).then((d) => {
    for (const provider of (d && d.auth && d.auth.social) || []) {
      if (!Object.prototype.hasOwnProperty.call(NAMES, provider)) continue;
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'secondary';
      b.textContent = 'Continue with ' + NAMES[provider];
      b.addEventListener('click', async () => {
        const back = '/device' + (code ? '?user_code=' + encodeURIComponent(code.slice(0, 32)) : '');
        const r = await api('/sign-in/social', { provider, callbackURL: back, errorCallbackURL: back });
        if (r.ok && r.data && typeof r.data.url === 'string' && r.data.url.startsWith('https://')) location.assign(r.data.url);
        else say(errorOf(r));
      });
      $('social').appendChild(b);
      // From the app's "Continue with …": start that provider at once, unless already signed in here.
      if (provider === wanted) api('/get-session').then((s) => { if (!(s.ok && s.data && s.data.user)) b.click(); });
    }
    if ($('social').childElementCount) {
      const or = document.createElement('p');
      or.className = 'muted or';
      or.textContent = 'or with your email address';
      $('social').appendChild(or);
    }
  }).catch(() => { /* email and password still work */ });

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
