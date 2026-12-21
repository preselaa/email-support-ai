// Stores: the store switcher + the "Stores" page where each store's keys are set up.
// One dashboard can run many stores. Each store has its own inbox, Shopify, AI key and playbook.
window.Stores = (() => {
  const B = window.Backend || {};
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const icons = () => window.lucide && window.lucide.createIcons();
  const toast = (...a) => window.App?.toast?.(...a);
  const ls = { get(k, d) { try { return JSON.parse(localStorage.getItem('psa_' + k)) ?? d; } catch { return d; } }, set(k, v) { try { localStorage.setItem('psa_' + k, JSON.stringify(v)); } catch {} } };
  const COLORS = ['#3b82f6', '#a855f7', '#22c55e', '#f59e0b', '#ef4444', '#06b6d4', '#ec4899'];
  const DEMO = [{ id: 'demo', slug: 'presela', name: 'Presela', support_email: 'support@presela.com', shopify_domain: 'jz0znt-h1.myshopify.com', color: '#3b82f6', signature: 'Presela Support', tone: 'Friendly & short', rep_hourly_rate: 17, minutes_per_email: 4, escalate_phone: '', paused: false, last_sync: null, last_error: null }];

  let list = [], currentId = null, status = null /* {shared_ai, byId} */, tests = {}, listeners = [], busy = {};
  const S = { demo: !B.enabled };
  S.list = () => list;
  S.current = () => list.find(s => s.id === currentId) || list[0];
  S.onChange = (fn) => listeners.push(fn);
  const emit = (reason) => listeners.forEach(fn => fn(S.current(), reason));

  S.init = async () => {
    list = B.enabled ? await B.listStores() : ls.get('demo_stores', DEMO);
    currentId = ls.get('store', null); if (!list.find(s => s.id === currentId)) currentId = list[0]?.id || null;
    S.renderSwitcher();
  };
  const persistDemo = () => { if (S.demo) ls.set('demo_stores', list); };

  S.select = (id) => { if (id === currentId) return; currentId = id; ls.set('store', id); S.renderSwitcher(); emit('switch'); };

  // current store's settings/paused: saved to its own row
  S.saveSettings = (s) => {
    const st = S.current(); if (!st) return;
    Object.assign(st, { rep_hourly_rate: s.repHourly, minutes_per_email: s.minutesPerEmail, escalate_phone: s.escalatePhone, signature: s.signature, tone: s.tone }); persistDemo();
    if (B.live) return B.saveSettings(st.id, s);
  };
  S.setPaused = (p) => { const st = S.current(); if (!st) return; st.paused = p; persistDemo(); if (B.live) B.setPaused(st.id, p); };

  // ---------- Switcher (replaces the old logo block) ----------
  S.renderSwitcher = () => {
    const el = $('#storeSwitch'); if (!el) return; const c = S.current();
    if (!c) { el.innerHTML = `<button class="brand store-btn" id="storeBtn"><div class="brand-logo"><i data-lucide="plus"></i></div><div class="store-txt"><div class="brand-name">Add your store</div><div class="brand-sub">Support AI</div></div></button>`; $('#storeBtn').onclick = S.addStore; icons(); return; }
    el.innerHTML = `<button class="brand store-btn" id="storeBtn" aria-haspopup="true">
        <div class="brand-logo" style="background:linear-gradient(135deg, ${c.color}, color-mix(in srgb, ${c.color} 55%, #a855f7));box-shadow:0 6px 20px color-mix(in srgb, ${c.color} 45%, transparent)"><i data-lucide="bot"></i></div>
        <div class="store-txt"><div class="brand-name">${esc(c.name)}</div><div class="brand-sub">Support AI</div></div><i data-lucide="chevrons-up-down" class="store-chev"></i></button>
      <div class="store-menu" id="storeMenu" hidden>
        ${list.map(s => `<button class="store-opt ${s.id === c.id ? 'on' : ''}" data-id="${s.id}"><span class="sdot" style="background:${s.color}"></span><span>${esc(s.name)}<small>${esc(s.support_email)}</small></span>${s.id === c.id ? '<i data-lucide="check"></i>' : ''}</button>`).join('')}
        <div class="store-sep"></div>
        <button class="store-opt" data-add><i data-lucide="plus-circle"></i><span>Add a store</span></button>
        <button class="store-opt" data-manage><i data-lucide="key-round"></i><span>Manage stores & keys</span></button>
      </div>`;
    const menu = $('#storeMenu');
    $('#storeBtn').onclick = (e) => { e.stopPropagation(); menu.hidden = !menu.hidden; };
    menu.querySelectorAll('[data-id]').forEach(b => b.onclick = () => { menu.hidden = true; S.select(b.dataset.id); });
    menu.querySelector('[data-add]').onclick = () => { menu.hidden = true; S.addStore(); };
    menu.querySelector('[data-manage]').onclick = () => { menu.hidden = true; document.querySelector('.nav-item[data-view="stores"]').click(); };
    icons();
  };
  document.addEventListener('click', (e) => { const m = $('#storeMenu'); if (m && !m.hidden && !e.target.closest('#storeSwitch')) m.hidden = true; });

  // ---------- Form dialog (same look as the other custom dialogs) ----------
  function formModal({ title, icon = 'settings', tone = 'blue', intro = '', fields, confirm = 'Save', steps = null }) {
    return new Promise(resolve => {
      const el = document.createElement('div'); el.className = 'modal-overlay';
      el.innerHTML = `<div class="modal wide" role="dialog" aria-modal="true">
        <div class="modal-icon ${tone}"><i data-lucide="${icon}"></i></div><h3 class="modal-title">${title}</h3>${intro ? `<p class="modal-body">${intro}</p>` : ''}
        ${steps ? `<ol class="fm-steps">${steps.map(x => `<li>${x}</li>`).join('')}</ol>` : ''}
        <div class="fm">${fields.map(f => `<label class="fm-field"><span class="fm-label">${f.label}${f.optional ? ' <i>optional</i>' : ''}</span>
          <input class="modal-input" data-k="${f.key}" type="${f.type || 'text'}" placeholder="${esc(f.saved ? '•••••••• saved. Leave blank to keep it.' : f.placeholder || '')}" value="${esc(f.value || '')}" autocomplete="off" spellcheck="false">${f.help ? `<small>${f.help}</small>` : ''}</label>`).join('')}</div>
        <div class="fm-err" hidden></div>
        <div class="modal-actions"><button class="btn ghost" data-r="0">Cancel</button><button class="btn" data-r="1">${confirm}</button></div></div>`;
      document.body.appendChild(el); icons(); requestAnimationFrame(() => el.classList.add('show'));
      el.querySelector('.modal-input')?.focus();
      const done = (v) => { el.classList.remove('show'); setTimeout(() => el.remove(), 180); document.removeEventListener('keydown', key); resolve(v); };
      const key = (e) => { if (e.key === 'Escape') done(null); };
      document.addEventListener('keydown', key);
      el.onclick = (e) => { if (e.target === el) done(null); };
      el.querySelector('[data-r="0"]').onclick = () => done(null);
      el.querySelector('[data-r="1"]').onclick = () => {
        const out = {}; el.querySelectorAll('[data-k]').forEach(i => out[i.dataset.k] = i.value.trim());
        const miss = fields.find(f => f.required && !out[f.key]);
        if (miss) { const er = el.querySelector('.fm-err'); er.hidden = false; er.textContent = `${miss.label} is needed.`; return; }
        done(out);
      };
      el.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.matches('input')) el.querySelector('[data-r="1"]').click(); });
    });
  }

  // ---------- What each connection needs, and where to find it ----------
  const link = (u, t) => `<a href="${u}" target="_blank" rel="noopener">${t}</a>`;
  const SERVICES = {
    mail: { label: 'Email inbox', sub: 'Atomic Mail', icon: 'mail', color: '#3b82f6', required: true },
    shopify: { label: 'Shopify', sub: 'Orders, refunds, addresses', icon: 'shopping-bag', color: '#22c55e', required: true },
    ai: { label: 'AI', sub: 'Claude writes the replies', icon: 'brain', color: '#a855f7', required: true },
    reign: { label: 'Reign CRM', sub: 'VIP cancels (optional)', icon: 'crown', color: '#f59e0b', required: false },
  };
  function formFor(svc, st) {
    if (svc === 'mail') return { title: `Connect ${st.name}'s inbox`, icon: 'mail', intro: `Lets the AI read and answer emails sent to <b>${esc(st.support_email)}</b>.`,
      steps: [`Open ${link('https://dashboard.atomicmail.ai', 'dashboard.atomicmail.ai')} and open this store's support inbox.`, 'Click <b>Connect</b> on the inbox.', 'Copy the <b>API key</b> shown there and paste it below.'],
      fields: [{ key: 'atomic_mail_api_key', label: 'Inbox API key', type: 'password', required: !status?.byId?.[st.id]?.has.mail, saved: status?.byId?.[st.id]?.has.mail }], secrets: ['atomic_mail_api_key'] };
    if (svc === 'shopify') return { title: `Connect ${st.name}'s Shopify`, icon: 'shopping-bag', intro: 'Lets the AI look up orders. Refunds and changes only happen when you click Take action.',
      steps: ['In Shopify admin go to <b>Settings → Apps and sales channels → Develop apps</b>, then <b>Build apps in Dev Dashboard</b>.', 'Create an app. Give it the scopes <b>read_orders, write_orders, read_customers</b> (add <b>read_all_orders</b> to see orders older than 60 days). Install it on this store.', 'Open the app\'s <b>Settings</b> tab and copy the <b>Client ID</b> and <b>Secret</b>.'],
      fields: [{ key: 'shopify_domain', label: 'Store address', placeholder: 'your-store.myshopify.com', value: st.shopify_domain || '', required: true, help: 'The .myshopify.com address (Settings → Domains), not your public website.', store: true },
        { key: 'shopify_client_id', label: 'Client ID', type: 'password', saved: status?.byId?.[st.id]?.has.shopify, optional: true },
        { key: 'shopify_client_secret', label: 'Client secret', type: 'password', saved: status?.byId?.[st.id]?.has.shopify, optional: true },
        { key: 'shopify_admin_token', label: 'Or: Admin API token (older apps)', type: 'password', optional: true, help: 'Only if this store already has an older custom app with a token starting <code>shpat_</code>. Skip it otherwise.' }],
      secrets: ['shopify_client_id', 'shopify_client_secret', 'shopify_admin_token'] };
    if (svc === 'ai') return { title: 'Connect the AI', icon: 'brain', intro: 'Claude categorizes each email and writes the draft.',
      steps: [`Open ${link('https://console.anthropic.com/settings/keys', 'console.anthropic.com → API keys')} and create a key.`, 'Paste it below. Leave it empty to use the one shared key set in Supabase for all your stores.'],
      fields: [{ key: 'anthropic_api_key', label: 'Anthropic API key', type: 'password', optional: true, saved: status?.byId?.[st.id]?.has.ai, help: 'A separate key per store lets you see each store\'s AI cost on its own.' }], secrets: ['anthropic_api_key'] };
    return { title: 'Connect Reign', icon: 'crown', intro: 'Optional. Without it, "Cancel VIP" is marked for you to do by hand in Reign.',
      steps: ['Reign has no confirmed public API yet. When you have an API address and key, paste them here.'],
      fields: [{ key: 'reign_api_url', label: 'API address', placeholder: 'https://…', optional: true }, { key: 'reign_api_key', label: 'API key', type: 'password', optional: true, saved: status?.byId?.[st.id]?.has.reign }], secrets: ['reign_api_url', 'reign_api_key'] };
  }

  const needLive = () => window.modal({ title: 'Connect Supabase first', body: 'Keys are stored safely in your Supabase database, so this needs the backend. Put your Supabase URL and anon key in <code>js/config.js</code> (README, step 3), then come back here.', icon: 'database', confirm: 'Got it', cancel: '' });
  const fail = (e) => window.modal({ title: 'That did not work', body: esc(e.message || e), icon: 'alert-triangle', tone: 'red', confirm: 'OK', cancel: '' });

  async function loadStatus() {
    if (!B.enabled || !B.hasToken()) return;
    try { const r = await B.admin({ action: 'status' }); status = { shared_ai: r.shared_ai, byId: Object.fromEntries(r.stores.map(s => [s.id, s])) }; list.forEach(s => { const x = status.byId[s.id]; if (x) { s.last_sync = x.last_sync; s.last_error = x.last_error; } }); } catch (e) { status = null; }
  }

  S.setup = async (storeId, svc) => {
    const st = list.find(s => s.id === storeId);
    if (S.demo) return needLive();
    try { if (!B.hasToken()) { await B.unlock(); await loadStatus(); } } catch { return; }
    const f = formFor(svc, st);
    const v = await formModal({ title: f.title, icon: f.icon, intro: f.intro, steps: f.steps, fields: f.fields, confirm: 'Save & test' });
    if (!v) return;
    try {
      const secrets = {}; f.secrets.forEach(k => { if (v[k]) secrets[k] = v[k]; });
      const storePatch = { id: storeId }; f.fields.filter(x => x.store).forEach(x => storePatch[x.key] = v[x.key]);
      const r = await B.admin({ action: 'save', store: storePatch, secrets });
      Object.assign(st, r.store); await loadStatus(); S.renderPage();
      await S.test(storeId, svc);
    } catch (e) { fail(e); }
  };

  S.test = async (storeId, svc = 'all') => {
    if (S.demo) return needLive();
    busy[storeId + svc] = true; S.renderPage();
    try {
      if (!B.hasToken()) await B.unlock();
      const r = await B.admin({ action: 'test', store_id: storeId, service: svc });
      tests[storeId] = tests[storeId] || {}; r.results.forEach(x => tests[storeId][x.service] = x);
      const bad = r.results.filter(x => !x.ok);
      if (!bad.length) toast(r.results.length === 1 ? r.results[0].detail : 'Everything connected', '', 'check-circle');
      else if (svc !== 'all' || bad.length) await window.modal({ title: `${SERVICES[bad[0].service].label} did not connect`, body: esc(bad[0].detail), icon: 'plug-zap', tone: 'red', confirm: 'OK', cancel: '' });
    } catch (e) { if (e.message !== 'Cancelled') fail(e); }
    delete busy[storeId + svc]; S.renderPage();
  };

  S.fetchNow = async (storeId) => {
    if (S.demo) return needLive();
    busy[storeId + 'fetch'] = true; S.renderPage();
    try { const r = await B.fetchNow(storeId); toast(r.skipped ? 'Connect the inbox first' : `Checked the inbox: ${r.fetched} new, ${r.processed} processed`, r.skipped ? 'red' : '', 'inbox'); if (storeId === currentId) emit('reload'); }
    catch (e) { fail(e); }
    delete busy[storeId + 'fetch']; await loadStatus(); S.renderPage();
  };

  const storeFields = (st = {}) => [
    { key: 'name', label: 'Store name', placeholder: 'My Store', value: st.name || '', required: true },
    { key: 'support_email', label: 'Support email', placeholder: 'support@mystore.com', value: st.support_email || '', required: true, help: 'The inbox the AI answers. Replies are sent from this address.' },
    { key: 'signature', label: 'Email signature', placeholder: 'My Store Support', value: st.signature || '', help: 'How replies are signed.' },
    ...(st.id ? [{ key: 'shopify_domain', label: 'Shopify address', placeholder: 'your-store.myshopify.com', value: st.shopify_domain || '', optional: true }, { key: 'timezone', label: 'Time zone', placeholder: 'America/Los_Angeles', value: st.timezone || '', help: '"Today" on the dashboard uses this.' }] : []),
  ];

  S.addStore = async () => {
    const v = await formModal({ title: 'Add a store', icon: 'store', intro: 'Each store gets its own inbox, orders, playbook and numbers. You connect its keys next.', fields: storeFields(), confirm: 'Create store' });
    if (!v) return;
    if (S.demo) {
      const id = 'demo-' + Date.now().toString(36); const color = COLORS[list.length % COLORS.length];
      list.push({ id, slug: id, name: v.name, support_email: v.support_email, shopify_domain: '', color, signature: v.signature || v.name + ' Support', tone: 'Friendly & short', rep_hourly_rate: 17, minutes_per_email: 4, escalate_phone: '', paused: false, last_sync: null, last_error: null });
      persistDemo(); S.select(id); S.renderPage(); toast(`${v.name} added (demo)`, '', 'store'); return;
    }
    try {
      const r = await B.admin({ action: 'save', store: { ...v, color: COLORS[list.length % COLORS.length] } });
      list.push(r.store); await loadStatus(); S.select(r.store.id); document.querySelector('.nav-item[data-view="stores"]').click();
      toast(`${r.store.name} added. Now connect its inbox, Shopify and AI.`, '', 'store');
    } catch (e) { if (e.message !== 'Cancelled') fail(e); }
  };

  S.editStore = async (id) => {
    const st = list.find(s => s.id === id);
    const v = await formModal({ title: `Edit ${st.name}`, icon: 'pencil', fields: storeFields(st), confirm: 'Save' });
    if (!v) return;
    if (S.demo) { Object.assign(st, v); persistDemo(); S.renderSwitcher(); S.renderPage(); return; }
    try { const r = await B.admin({ action: 'save', store: { id, ...v } }); Object.assign(st, r.store); S.renderSwitcher(); S.renderPage(); toast('Store saved', '', 'save'); } catch (e) { if (e.message !== 'Cancelled') fail(e); }
  };

  S.unlockPage = async () => { try { await B.unlock(); await loadStatus(); S.renderPage(); } catch {} };

  // ---------- Stores page ----------
  const ago = (iso) => { if (!iso) return 'never'; const s = Math.max(1, Math.round((Date.now() - new Date(iso)) / 1000)); return s < 90 ? 'just now' : s < 5400 ? Math.round(s / 60) + ' min ago' : s < 129600 ? Math.round(s / 3600) + ' h ago' : Math.round(s / 86400) + ' days ago'; };
  S.renderPage = () => {
    const root = $('#storeList'); if (!root) return;
    $('#storeBanner').innerHTML = S.demo
      ? `<div class="banner amber"><i data-lucide="flask-conical"></i><div><b>Demo mode.</b> Stores you add here are saved in this browser only. To save real keys, connect Supabase in <code>js/config.js</code>.</div></div>`
      : !B.hasToken() ? `<div class="banner"><i data-lucide="lock"></i><div><b>Keys are locked.</b> Enter your setup password to see which connections are done and to change them.</div><button class="btn sm" id="unlockBtn"><i data-lucide="key-round"></i>Unlock</button></div>` : '';
    $('#unlockBtn') && ($('#unlockBtn').onclick = S.unlockPage);
    root.innerHTML = list.map(st => {
      const known = status?.byId?.[st.id]; const has = known?.has;
      const rows = Object.entries(SERVICES).map(([k, d]) => {
        const t = tests[st.id]?.[k]; const isSet = has ? has[k] : null;
        const shared = k === 'ai' && !isSet && status?.shared_ai;
        const state = t ? (t.ok ? 'ok' : 'bad') : isSet ? 'set' : shared ? 'set' : (has ? (d.required ? 'todo' : 'opt') : 'unk');
        const txt = t ? esc(t.detail) : isSet ? 'Key saved. Not tested yet.' : shared ? 'Using the shared AI key.' : has ? (d.required ? 'Not connected' : 'Not connected (optional)') : (S.demo ? 'Not connected' : 'Locked. Unlock to see status.');
        return `<div class="conn ${state}"><div class="conn-ic" style="color:${d.color};background:color-mix(in srgb, ${d.color} 16%, transparent)"><i data-lucide="${d.icon}"></i></div>
          <div class="conn-t"><b>${d.label}</b><span class="muted">${d.sub}</span><em>${txt}</em></div>
          <div class="conn-b"><span class="cs"><i data-lucide="${state === 'ok' ? 'check-circle-2' : state === 'bad' ? 'x-circle' : state === 'set' ? 'circle-dot' : 'circle'}"></i></span>
          <button class="btn ghost sm" data-setup="${st.id}|${k}"><i data-lucide="${isSet ? 'pencil' : 'plug'}"></i>${isSet ? 'Change' : 'Set up'}</button>
          ${isSet || shared ? `<button class="btn ghost sm" data-test="${st.id}|${k}" ${busy[st.id + k] || busy[st.id + 'all'] ? 'disabled' : ''}><i data-lucide="${busy[st.id + k] ? 'loader' : 'zap'}"></i>Test</button>` : ''}</div></div>`;
      }).join('');
      return `<div class="card store-card ${st.id === currentId ? 'is-current' : ''}">
        <div class="store-head"><div class="sdot big" style="background:${st.color}"></div>
          <div style="flex:1;min-width:0"><h3>${esc(st.name)} ${st.id === currentId ? '<span class="tag blue">Viewing</span>' : ''}${st.active === false ? '<span class="tag">Off</span>' : ''}</h3>
            <p class="muted">${esc(st.support_email)}${st.shopify_domain ? ' · ' + esc(st.shopify_domain) : ''} · last checked ${ago(S.demo ? null : st.last_sync)}</p>
            ${st.last_error ? `<p class="store-err"><i data-lucide="alert-triangle"></i>${esc(st.last_error)}</p>` : ''}</div>
          <div class="store-actions">${st.id !== currentId ? `<button class="btn ghost sm" data-view-store="${st.id}"><i data-lucide="eye"></i>View</button>` : ''}
            <button class="btn ghost sm" data-fetch="${st.id}" ${busy[st.id + 'fetch'] ? 'disabled' : ''}><i data-lucide="${busy[st.id + 'fetch'] ? 'loader' : 'refresh-cw'}"></i>Fetch emails now</button>
            <button class="btn ghost sm" data-test="${st.id}|all" ${busy[st.id + 'all'] ? 'disabled' : ''}><i data-lucide="zap"></i>Test all</button>
            <button class="btn ghost sm" data-edit="${st.id}"><i data-lucide="pencil"></i>Edit</button></div></div>
        <div class="conn-list">${rows}</div></div>`;
    }).join('');
    root.querySelectorAll('[data-setup]').forEach(b => b.onclick = () => S.setup(...b.dataset.setup.split('|')));
    root.querySelectorAll('[data-test]').forEach(b => b.onclick = () => S.test(...b.dataset.test.split('|')));
    root.querySelectorAll('[data-fetch]').forEach(b => b.onclick = () => S.fetchNow(b.dataset.fetch));
    root.querySelectorAll('[data-edit]').forEach(b => b.onclick = () => S.editStore(b.dataset.edit));
    root.querySelectorAll('[data-view-store]').forEach(b => b.onclick = () => S.select(b.dataset.viewStore));
    $('#addStoreBtn').onclick = S.addStore;
    icons();
  };
  S.onShow = async () => { S.renderPage(); if (B.enabled && B.hasToken()) { await loadStatus(); S.renderPage(); } };

  return S;
})();
