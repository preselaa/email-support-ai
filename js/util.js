// Small shared helpers. The most important one is esc(): EVERY piece of text that came from an email, a customer
// or the database goes through it before it is put on the page, so a bad email can never run code here (bug 6).
window.U = (() => {
  const MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' };
  const esc = (s) => String(s ?? '').replace(/[&<>"'`]/g, (c) => MAP[c]);
  // values that go into style="" or data-lucide="" are checked against a strict pattern instead of escaped
  const color = (c, d = '#3b82f6') => (/^#[0-9a-fA-F]{3,8}$/.test(String(c ?? '')) ? c : d);
  const icon = (i, d = 'tag') => (/^[a-z0-9-]{1,40}$/.test(String(i ?? '')) ? i : d);
  const $ = (s, root = document) => root.querySelector(s);
  const $$ = (s, root = document) => [...root.querySelectorAll(s)];
  const icons = () => window.lucide && window.lucide.createIcons();
  const ago = (t) => { const s = Math.max(0, Math.floor((Date.now() - new Date(t)) / 1000)); if (s < 60) return s + 's ago'; if (s < 3600) return Math.floor(s / 60) + 'm ago'; if (s < 86400) return Math.floor(s / 3600) + 'h ago'; return Math.floor(s / 86400) + 'd ago'; };
  const fmtDate = (d) => { d = new Date(d); return new Date().toDateString() === d.toDateString() ? d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }); };
  const fmtFull = (d) => (d ? new Date(d).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '—');
  const initials = (n) => String(n || '?').split(/\s+/).map((x) => x[0] || '').join('').slice(0, 2).toUpperCase();
  const usd = (cents) => '$' + (Number(cents || 0) / 100).toFixed(2);
  const COLORS = ['#3b82f6', '#a855f7', '#22c55e', '#f59e0b', '#ef4444', '#06b6d4', '#ec4899', '#8b5cf6'];
  const colorFor = (s) => COLORS[[...String(s || '')].reduce((a, c) => a + c.charCodeAt(0), 0) % COLORS.length];
  const pct = (a, b) => (b > 0 ? Math.round((a / b) * 100) + '%' : '—');      // never "NaN%"

  function toast(msg, cls = '', ic = 'check-circle') {
    const t = document.createElement('div'); t.className = 'toast ' + cls; t.setAttribute('role', 'status');
    t.innerHTML = `<i data-lucide="${icon(ic)}"></i><span>${esc(msg)}</span>`;
    $('#toasts').appendChild(t); icons(); setTimeout(() => t.remove(), cls === 'red' ? 7000 : 3500);
  }

  // Custom dialog. `title`, `body`, `details` values and `input` placeholder are plain text. `html` is trusted markup built by the caller with esc().
  function modal({ title, body = '', html = '', icon: ic = 'help-circle', tone = 'blue', confirm = 'Confirm', cancel = 'Cancel', input = null, inputType = 'text', inputValue = '', details = [], wide = false }) {
    return new Promise((resolve) => {
      const el = document.createElement('div'); el.className = 'modal-overlay';
      el.innerHTML = `<div class="modal ${wide ? 'wide' : ''}" role="dialog" aria-modal="true">
        <div class="modal-icon ${esc(tone)}"><i data-lucide="${icon(ic)}"></i></div>
        <h3 class="modal-title">${esc(title)}</h3>${body ? `<p class="modal-body">${esc(body)}</p>` : ''}${html}
        ${details.length ? `<div class="modal-details">${details.map(([k, v]) => `<div><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join('')}</div>` : ''}
        ${input !== null ? `<input type="${esc(inputType)}" class="modal-input" placeholder="${esc(input)}" value="${esc(inputValue)}" autocomplete="off">` : ''}
        <div class="modal-actions">${cancel ? `<button class="btn ghost" data-r="0">${esc(cancel)}</button>` : ''}<button class="btn ${tone === 'red' ? 'danger' : tone === 'amber' ? 'amber' : tone === 'green' ? 'green' : ''}" data-r="1">${esc(confirm)}</button></div></div>`;
      document.body.appendChild(el); icons();
      requestAnimationFrame(() => el.classList.add('show'));
      const inp = $('.modal-input', el); (inp || $('[data-r="1"]', el)).focus();
      const done = (v) => { el.classList.remove('show'); setTimeout(() => el.remove(), 180); document.removeEventListener('keydown', key, true); resolve(v); };
      const no = () => done(input !== null ? null : false);
      const key = (e) => { if (e.key === 'Escape') { e.stopPropagation(); no(); } if (e.key === 'Enter' && !e.target.matches('textarea')) { e.preventDefault(); $('[data-r="1"]', el).click(); } };
      document.addEventListener('keydown', key, true);
      el.onclick = (e) => { if (e.target === el) no(); };
      $$('[data-r]', el).forEach((b) => (b.onclick = () => (b.dataset.r === '1' ? done(input !== null ? (inp.value.trim() || null) : true) : no())));
    });
  }

  // Form dialog. Labels, help and steps are trusted text written in this app (they may contain <b>, <a>); values are escaped.
  function formModal({ title, icon: ic = 'settings', tone = 'blue', intro = '', fields, confirm = 'Save', steps = null, note = '' }) {
    return new Promise((resolve) => {
      const el = document.createElement('div'); el.className = 'modal-overlay';
      const field = (f) => `<label class="fm-field"><span class="fm-label">${f.label}${f.optional ? ' <i>optional</i>' : ''}</span>${
        f.type === 'select' ? `<select class="modal-input" data-k="${esc(f.key)}">${f.options.map(([v, l]) => `<option value="${esc(v)}" ${v === f.value ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`
        : f.type === 'textarea' ? `<textarea class="modal-input" rows="${f.rows || 4}" data-k="${esc(f.key)}" placeholder="${esc(f.placeholder || '')}">${esc(f.value || '')}</textarea>`
        : `<input class="modal-input" data-k="${esc(f.key)}" type="${esc(f.type || 'text')}" placeholder="${esc(f.saved ? '•••••••• saved. Leave blank to keep it.' : f.placeholder || '')}" value="${esc(f.value || '')}" autocomplete="off" spellcheck="false">`}${f.help ? `<small>${f.help}</small>` : ''}</label>`;
      el.innerHTML = `<div class="modal wide" role="dialog" aria-modal="true">
        <div class="modal-icon ${esc(tone)}"><i data-lucide="${icon(ic)}"></i></div><h3 class="modal-title">${esc(title)}</h3>${intro ? `<p class="modal-body">${intro}</p>` : ''}
        ${steps ? `<ol class="fm-steps">${steps.map((x) => `<li>${x}</li>`).join('')}</ol>` : ''}
        <div class="fm">${fields.map(field).join('')}</div>${note ? `<p class="muted" style="margin-top:10px">${note}</p>` : ''}
        <div class="fm-err" hidden></div>
        <div class="modal-actions"><button class="btn ghost" data-r="0">Cancel</button><button class="btn" data-r="1">${esc(confirm)}</button></div></div>`;
      document.body.appendChild(el); icons(); requestAnimationFrame(() => el.classList.add('show'));
      $('.modal-input', el)?.focus();
      const done = (v) => { el.classList.remove('show'); setTimeout(() => el.remove(), 180); document.removeEventListener('keydown', key, true); resolve(v); };
      const key = (e) => { if (e.key === 'Escape') { e.stopPropagation(); done(null); } };
      document.addEventListener('keydown', key, true);
      el.onclick = (e) => { if (e.target === el) done(null); };
      $('[data-r="0"]', el).onclick = () => done(null);
      $('[data-r="1"]', el).onclick = () => {
        const out = {}; $$('[data-k]', el).forEach((i) => (out[i.dataset.k] = i.value.trim()));
        const miss = fields.find((f) => f.required && !out[f.key]);
        if (miss) { const er = $('.fm-err', el); er.hidden = false; er.textContent = `${miss.plain || miss.key} is needed.`; return; }
        done(out);
      };
      el.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.matches('input')) $('[data-r="1"]', el).click(); });
    });
  }

  function copy(text, label = 'text') {
    const ok = () => toast(`Copied ${label}`, '', 'copy');
    return (navigator.clipboard?.writeText(text) || Promise.reject()).then(() => { ok(); return true; }).catch(() => {
      const ta = document.createElement('textarea'); ta.value = text; document.body.appendChild(ta); ta.select(); let done = false; try { done = document.execCommand('copy'); } catch { /* below */ } ta.remove();
      if (done) ok(); else toast('Could not copy. Select the text and copy it by hand.', 'red', 'alert-triangle'); return done;
    });
  }
  const ls = { get(k, d) { try { return JSON.parse(localStorage.getItem('psa_' + k)) ?? d; } catch { return d; } }, set(k, v) { try { localStorage.setItem('psa_' + k, JSON.stringify(v)); } catch { /* private mode */ } } };

  return { esc, color, icon, $, $$, icons, ago, fmtDate, fmtFull, initials, usd, colorFor, pct, toast, modal, formModal, copy, ls };
})();
window.modal = window.U.modal;
