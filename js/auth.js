// Login. Always on in the real app: there is no "no-login" mode any more.
//   1. email + password (accounts are made by invitation only)
//   2. a 6-digit code from an authenticator app (set up on first login)
// The demo needs no login because it holds no real data.
window.Auth = (() => {
  const B = window.LiveBackend;
  const { $, $$, esc, icons } = window.U;
  let mode = 'login', factorId = null, onDone = () => {}, wantsReset = false;
  const ov = () => $('#authOverlay');
  const msg = (t, bad) => { const m = $('#authMsg'); m.textContent = t || ''; m.style.color = bad ? 'var(--red)' : 'var(--muted)'; };

  const MODES = {
    login: { title: 'Log in', button: 'Log in', email: true, pass: true, code: false },
    forgot: { title: 'Reset password', button: 'Send reset link', email: true, pass: false, code: false },
    reset: { title: 'Choose a password', button: 'Save password', email: false, pass: true, code: false },
    enroll: { title: 'Set up your second code', button: 'Turn it on', email: false, pass: false, code: true },
    code: { title: 'Enter your code', button: 'Continue', email: false, pass: false, code: true },
    noaccess: { title: 'No access yet', button: 'Check again', email: false, pass: false, code: false },
  };
  function setMode(m, extraHtml = '') {
    mode = m; const c = MODES[m];
    $('#authTitle').textContent = c.title; $('#authSubmit').textContent = c.button;
    $('#authEmail').hidden = !c.email; $('#authPassword').hidden = !c.pass; $('#authCode').hidden = !c.code;
    $('#authPassword').autocomplete = m === 'login' ? 'current-password' : 'new-password';
    $('#authPassword').placeholder = m === 'reset' ? 'New password (12+ characters)' : 'Password';
    $('#authExtra').innerHTML = extraHtml;
    $('[data-auth=forgot]').hidden = m !== 'login'; $('[data-auth=login]').hidden = m === 'login'; $('[data-auth=demo]').hidden = m !== 'login';
    msg(''); if (c.code) { $('#authCode').value = ''; $('#authCode').focus(); }
    icons();
  }
  const show = (m = 'login', extra = '') => { ov().hidden = false; setMode(m, extra); };
  const hide = () => { ov().hidden = true; };

  // A person who already has a second code must enter it before Supabase lets them change the password.
  async function resetPassword(text) {
    wantsReset = true;
    const st = await B.mfaState();
    if (st.level !== 'aal2' && st.verified.length) { factorId = st.verified[0].id; return show('code', '<p class="muted">First type the 6-digit code from your authenticator app. Then you can pick a new password.</p>'); }
    show('reset', `<p class="muted">${esc(text)}</p>`);
  }

  // After the password step: make sure the second code is set up and entered, then check which stores this person may see.
  async function afterPassword() {
    const st = await B.mfaState();
    if (st.level !== 'aal2') {
      if (st.verified.length) { factorId = st.verified[0].id; return show('code', '<p class="muted">Open your authenticator app and type the 6-digit code for Support AI.</p>'); }
      const e = await B.mfaEnroll(); factorId = e.factorId;
      // the QR picture comes from Supabase as an SVG data address; it is shown as an image, never as page code
      const qr = /^data:image\/svg\+xml/.test(e.qr) ? `<img class="qr" alt="QR code" src="${esc(e.qr)}">` : '';
      return show('enroll', `<p class="muted">One-time setup. It keeps strangers out even if your password leaks.</p><ol class="fm-steps"><li>Install an authenticator app on your phone (Google Authenticator, Authy, or 1Password).</li><li>In the app, tap <b>+</b> and scan this picture.</li><li>Type the 6-digit code it shows.</li></ol>${qr}<p class="muted">Cannot scan? Type this key into the app instead:<br><code class="secret">${esc(e.secret)}</code></p>`);
    }
    const me = await B.whoami();
    if (!me.stores.length && me.email_confirmed === false) return show('noaccess', `<p class="muted">The address <b>${esc(me.email)}</b> has not been confirmed yet. Open the email from Supabase and click its link, then press the button.</p>`);
    if (!me.stores.length) return show('noaccess', `<p class="muted">You are logged in as <b>${esc(me.email)}</b>, but this address has not been invited to any store. Ask the store owner to invite exactly this address.</p><p class="muted">Are you the owner? Then the owner's email is not set to this address yet. See SETUP.md, step 3.</p>`);
    hide(); onDone(me);
  }

  async function submit(e) {
    e.preventDefault();
    const email = $('#authEmail').value.trim(), password = $('#authPassword').value, code = $('#authCode').value.replace(/\D/g, '');
    $('#authSubmit').disabled = true;
    try {
      if (mode === 'login') { await B.signIn(email, password); await afterPassword(); }
      else if (mode === 'forgot') { await B.forgot(email); msg('If that address has an account, a reset link is on its way.'); }
      else if (mode === 'reset') { if (password.length < 12) throw new Error('Use at least 12 characters.'); await B.setPassword(password); wantsReset = false; history.replaceState(null, '', location.pathname); await afterPassword(); }
      else if (mode === 'enroll' || mode === 'code') { if (code.length !== 6) throw new Error('Type the 6-digit code.'); await B.mfaVerify(factorId, code); if (wantsReset) await resetPassword('Pick a new password to finish.'); else await afterPassword(); }
      else if (mode === 'noaccess') await afterPassword();
    } catch (err) {
      const t = String(err.message || err);
      msg(/invalid login/i.test(t) ? 'Wrong email or password.' : /invalid totp|code/i.test(t) && (mode === 'code' || mode === 'enroll') ? 'That code was not right. Wait for the next one and try again.' : t, true);
    }
    $('#authSubmit').disabled = false;
  }

  function init(done) {
    onDone = done;
    $('#authForm').onsubmit = submit;
    $$('[data-auth]').forEach((a) => (a.onclick = () => { if (a.dataset.auth === 'demo') { sessionStorage.setItem('psa_demo', '1'); location.reload(); } else if (a.dataset.auth === 'login') { B.signOut().finally(() => setMode('login')); } else setMode(a.dataset.auth); }));
    B.onAuth((ev) => { if (ev === 'PASSWORD_RECOVERY') setTimeout(() => resetPassword('Pick a new password to finish.').catch(() => {}), 0); if (ev === 'SIGNED_OUT') show('login'); });
  }

  // Called on page load. Invitation and reset links arrive with a session already in the address.
  async function ensure() {
    const hash = window.__FIRST_HASH || location.hash;
    const s = await B.session();
    if (/type=(invite|recovery|signup)/.test(hash) && s) return resetPassword('Welcome. Choose a password to finish setting up your login.');
    if (/error_code=|error=/.test(hash) && !s) { show('login'); return msg('That link is too old or was already used. Press "Forgot password?" to get a new one.', true); }
    if (!s) return show('login');
    try { await afterPassword(); } catch (e) { show('login'); msg(String(e.message || e), true); }
  }
  return { init, ensure, show, hide, signOut: () => B.signOut() };
})();
