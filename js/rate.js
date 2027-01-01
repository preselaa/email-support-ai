// The small public page behind "Rate this reply". It only sends the signed link and the answer. It reads nothing.
(() => {
  const token = location.hash.slice(1), C = window.CONFIG || {}, $ = (id) => document.getElementById(id);
  history.replaceState(null, '', location.pathname);
  const say = (t, n) => { $('title').textContent = t; $('note').textContent = n; };
  if (!token) { $('buttons').hidden = true; return say('This link is not complete', 'Please open it again from the email.'); }
  document.querySelectorAll('button').forEach((b) => b.addEventListener('click', async () => {
    document.querySelectorAll('button').forEach((x) => (x.disabled = true));
    try {
      const r = await fetch(C.SUPABASE_URL + '/functions/v1/store-admin', { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: C.SUPABASE_ANON_KEY }, body: JSON.stringify({ action: 'rate', token, verdict: b.dataset.v }) });
      const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || 'Please try again in a moment.');
      $('buttons').hidden = true; say('Thank you!', b.dataset.v === 'good' ? 'We are glad it helped.' : 'We are sorry. Reply to our email and we will make it right.');
    } catch (e) { say('That did not work', e.message); document.querySelectorAll('button').forEach((x) => (x.disabled = false)); }
  }));
})();
