// The password reset page. With no token: asks for the address and has a link sent. With the token from that link
// (Better Auth sends the browser here with ?token=…): the new password. Text is set with textContent only.
'use strict';
(function () {
  const $ = (id) => document.getElementById(id);
  const say = (text) => { $('message').textContent = text; };
  const api = async (path, body) => {
    const res = await fetch('/api/auth' + path, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    let data = null;
    try { data = await res.json(); } catch { /* empty */ }
    return { ok: res.ok, status: res.status, data };
  };
  const errorOf = (r) => (r.data && (r.data.message || r.data.error)) || 'Something went wrong (' + r.status + ').';

  $('server').textContent = location.host;
  const query = new URLSearchParams(location.search);
  const token = query.get('token') || '';
  // The token is in the address only until the page has it.
  if (token || query.get('error')) history.replaceState(null, '', '/reset-password');

  if (query.get('error')) say('That link has expired or was already used. Ask for a new one below.');
  $(token ? 'choose' : 'ask').hidden = false;

  $('ask').addEventListener('submit', async (e) => {
    e.preventDefault();
    const r = await api('/request-password-reset', { email: e.currentTarget.elements.email.value.trim(), redirectTo: '/reset-password' });
    if (!r.ok) { say(errorOf(r)); return; }
    $('ask').hidden = true;
    say('If there is an account for that address, a link is on its way. It works for an hour.');
  });

  $('choose').addEventListener('submit', async (e) => {
    e.preventDefault();
    const r = await api('/reset-password', { newPassword: e.currentTarget.elements.password.value, token });
    if (!r.ok) { say(errorOf(r)); return; }
    $('choose').hidden = true;
    say('Your password is changed. Sign in again in the OpenPixel app with the new one.');
  });
})();
