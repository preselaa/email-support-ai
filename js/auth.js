// Login / sign up / forgot password / reset password with Supabase Auth.
// Hidden while CONFIG.REQUIRE_AUTH is false. Open it anyway with #login to test.
(() => {
  const C = window.CONFIG || {}, sb = window.Backend?.sb;
  const $ = (s) => document.querySelector(s);
  const ov = $('#authOverlay'); let mode = 'login';
  const msg = (t, bad) => { $('#authMsg').textContent = t; $('#authMsg').style.color = bad ? 'var(--red)' : 'var(--muted)'; };

  function setMode(m) {
    mode = m;
    const cfg = { login: ['Log in', 'Log in', true], signup: ['Create account', 'Sign up', true], forgot: ['Reset password', 'Send reset link', false], reset: ['Choose a new password', 'Save password', true] }[m];
    $('#authTitle').textContent = cfg[0]; $('#authSubmit').textContent = cfg[1];
    $('#authPassword').hidden = !cfg[2]; $('#authEmail').hidden = m === 'reset';
    $('#authPassword').autocomplete = m === 'login' ? 'current-password' : 'new-password';
    document.querySelector('[data-auth=signup]').hidden = m !== 'login';
    document.querySelector('[data-auth=forgot]').hidden = m !== 'login';
    document.querySelector('[data-auth=login]').hidden = m === 'login';
    msg('');
  }
  const show = (m = 'login') => { ov.hidden = false; setMode(m); window.lucide && lucide.createIcons(); };
  const hide = () => { ov.hidden = true; };
  document.querySelectorAll('[data-auth]').forEach(a => a.onclick = () => setMode(a.dataset.auth));

  $('#authForm').onsubmit = async (e) => {
    e.preventDefault();
    if (!sb) return msg('Add your Supabase URL and anon key in js/config.js first.', true);
    const email = $('#authEmail').value.trim(), password = $('#authPassword').value;
    try {
      if (mode === 'login') { const { error } = await sb.auth.signInWithPassword({ email, password }); if (error) throw error; hide(); location.hash = ''; }
      if (mode === 'signup') { const { error } = await sb.auth.signUp({ email, password }); if (error) throw error; msg('Check your email to confirm your account.'); }
      if (mode === 'forgot') { const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname }); if (error) throw error; msg('Reset link sent. Check your email.'); }
      if (mode === 'reset') { const { error } = await sb.auth.updateUser({ password }); if (error) throw error; msg('Password updated.'); setTimeout(hide, 1200); }
    } catch (err) { msg(err.message || String(err), true); }
  };

  window.Auth = { show, hide, signOut: () => sb?.auth.signOut().then(() => C.REQUIRE_AUTH && show()) };

  if (sb) sb.auth.onAuthStateChange((ev) => { if (ev === 'PASSWORD_RECOVERY') show('reset'); if (ev === 'SIGNED_OUT' && C.REQUIRE_AUTH) show(); });
  (async () => {
    if (location.hash === '#login') return show();
    if (!C.REQUIRE_AUTH || !sb) return;
    const { data } = await sb.auth.getSession(); if (!data.session) show();
  })();
})();
