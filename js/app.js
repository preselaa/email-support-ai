(() => {
  const D = window.SUPPORT_DATA;
  const store = {
    get(k, d) { try { return JSON.parse(localStorage.getItem('psa_' + k)) ?? d; } catch { return d; } },
    set(k, v) { try { localStorage.setItem('psa_' + k, JSON.stringify(v)); } catch {} },
  };
  const savedCats = store.get('categories_v2', null);
  if (savedCats) savedCats.forEach(s => { const c = D.CATEGORIES.find(x => x.id === s.id); if (c) Object.assign(c, s); else D.CATEGORIES.push(s); });
  const B = window.Backend || {};
  const settings = Object.assign({ repHourly: 17, repSalary: 2800, minutesPerEmail: 4, escalatePhone: '', signature: 'Presela Support', tone: 'Friendly & short', businessHoursOnly: false, autoTagVIP: true }, store.get('settings', {}));

  let paused = false, feedFilter = 'all', inboxFilter = 'all', selectedTicket = null, selectedCustomer = null, search = '';
  const feed = [];
  const $ = (s) => document.querySelector(s);
  const catOf = (id) => D.CATEGORIES.find(c => c.id === id) || D.CATEGORIES[0];
  const icons = () => window.lucide && lucide.createIcons();
  const ago = (t) => { const s = Math.floor((Date.now() - t) / 1000); if (s < 60) return s + 's ago'; if (s < 3600) return Math.floor(s / 60) + 'm ago'; if (s < 86400) return Math.floor(s / 3600) + 'h ago'; return Math.floor(s / 86400) + 'd ago'; };
  const initials = (n) => n.split(' ').map(x => x[0]).join('').slice(0, 2).toUpperCase();
  const esc = (s) => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const statusTag = (s) => ({ resolved: '<span class="tag green"><i data-lucide="check"></i>Resolved</span>', pending: '<span class="tag amber"><i data-lucide="clock"></i>Draft</span>', escalated: '<span class="tag red"><i data-lucide="siren"></i>Escalated</span>', open: '<span class="tag blue">Open</span>' }[s] || '');

  // ---------- Navigation ----------
  const TITLES = {
    dashboard: ['Dashboard', 'Every email, every reply, in real time.'], live: ['Live Feed', 'Watch the AI work.'], inbox: ['Inbox', 'All customer emails and AI replies.'],
    approvals: ['Approvals', 'Drafts the AI wants you to check.'], escalations: ['Escalations', 'Only what truly needs you.'], customers: ['Customers', 'Full history per customer.'],
    analytics: ['Analytics', 'How support is performing.'], playbook: ['Playbook', 'The rules the AI follows.'], automations: ['Automations', 'Control what sends on its own.'],
    integrations: ['Integrations', 'Everything that can plug in, now and later.'], stores: ['Stores & Keys', 'Add stores and connect each one\'s inbox, Shopify and AI.'], settings: ['Settings', 'Guardrails and limits.'],
  };
  function go(view) {
    document.querySelectorAll('.nav-item').forEach(n => n.classList.toggle('active', n.dataset.view === view));
    document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id === 'view-' + view));
    $('#viewTitle').textContent = TITLES[view][0]; $('#viewSub').textContent = TITLES[view][1];
    $('#sidebar').classList.remove('open'); newSince = 0; $('#newPill')?.remove();
    render(view);
  }
  document.querySelectorAll('.nav-item').forEach(n => n.addEventListener('click', () => go(n.dataset.view)));
  document.addEventListener('click', e => { const g = e.target.closest('[data-goto]'); if (g) go(g.dataset.goto); });
  $('#menuBtn').onclick = () => $('#sidebar').classList.toggle('open');
  $('#globalSearch').oninput = (e) => { search = e.target.value.toLowerCase(); if (!document.querySelector('#view-inbox.active')) go('inbox'); else renderInbox(); };
  function setPausedUI(v, announce) {
    paused = v;
    $('#pauseBtn').innerHTML = paused ? '<i data-lucide="play"></i><span>Resume AI</span>' : '<i data-lucide="pause"></i><span>Pause AI</span>';
    document.querySelector('.ai-status').classList.toggle('paused', paused);
    document.querySelector('.ai-status b').textContent = paused ? 'AI Agent Paused' : 'AI Agent Online';
    if (announce) { window.Stores.setPaused(paused); toast(paused ? 'AI paused. New emails just wait for you.' : 'AI resumed.', paused ? 'red' : '', paused ? 'pause' : 'play'); }
    icons();
  }
  $('#pauseBtn').onclick = () => setPausedUI(!paused, true);

  function toast(msg, cls = '', icon = 'check-circle') {
    const t = document.createElement('div'); t.className = 'toast ' + cls; t.innerHTML = `<i data-lucide="${icon}"></i><span>${msg}</span>`;
    $('#toasts').appendChild(t); icons(); setTimeout(() => t.remove(), 3500);
  }

  // Custom dialog (replaces browser confirm/prompt/alert)
  function modal({ title, body = '', icon = 'help-circle', tone = 'blue', confirm = 'Confirm', cancel = 'Cancel', input = null, inputType = 'text', details = [] }) {
    return new Promise(resolve => {
      const el = document.createElement('div'); el.className = 'modal-overlay';
      el.innerHTML = `<div class="modal" role="dialog" aria-modal="true">
        <div class="modal-icon ${tone}"><i data-lucide="${icon}"></i></div>
        <h3 class="modal-title">${title}</h3>${body ? `<p class="modal-body">${body}</p>` : ''}
        ${details.length ? `<div class="modal-details">${details.map(([k, v]) => `<div><span>${k}</span><b>${esc(v)}</b></div>`).join('')}</div>` : ''}
        ${input !== null ? `<input type="${inputType}" class="modal-input" placeholder="${esc(input)}">` : ''}
        <div class="modal-actions">${cancel ? `<button class="btn ghost" data-r="0">${cancel}</button>` : ''}<button class="btn ${tone === 'red' ? 'danger' : tone === 'amber' ? 'amber' : tone === 'green' ? 'green' : ''}" data-r="1">${confirm}</button></div></div>`;
      document.body.appendChild(el); icons();
      requestAnimationFrame(() => el.classList.add('show'));
      const inp = el.querySelector('.modal-input'); (inp || el.querySelector('[data-r="1"]')).focus();
      const done = (v) => { el.classList.remove('show'); setTimeout(() => el.remove(), 180); document.removeEventListener('keydown', key); resolve(v); };
      const key = (e) => { if (e.key === 'Escape') done(input !== null ? null : false); if (e.key === 'Enter') el.querySelector('[data-r="1"]').click(); };
      document.addEventListener('keydown', key);
      el.onclick = (e) => { if (e.target === el) done(input !== null ? null : false); };
      el.querySelectorAll('[data-r]').forEach(b => b.onclick = () => done(b.dataset.r === '1' ? (input !== null ? (inp.value.trim() || null) : true) : (input !== null ? null : false)));
    });
  }
  window.modal = modal;

  // ---------- Stats ----------
  function stats() {
    const today = D.tickets.filter(t => Date.now() - t.time < 86400000);
    const resolved = today.filter(t => t.status === 'resolved').length;
    const escalated = D.tickets.filter(t => t.status === 'escalated').length;
    const pending = D.tickets.filter(t => t.status === 'pending').length;
    const customers = new Set(today.map(t => t.customer.email)).size;
    const avg = Math.round(today.reduce((a, t) => a + t.responseSec, 0) / (today.length || 1));
    const autoRate = today.length ? (resolved / today.length * 100) : 0;
    return { today: today.length, resolved, escalated, pending, customers, avg, autoRate };
  }
  function kpiHTML(s) {
    const k = [
      ['Emails today', s.today, 'mail', '#3b82f6', '+12%'], ['Resolved by AI', s.resolved, 'bot', '#22c55e', '+18%'],
      ['Waiting approval', s.pending, 'clock', '#f59e0b', ''], ['Escalated', s.escalated, 'siren', '#ef4444', '-30%'],
      ['Customers helped', s.customers, 'users', '#a855f7', '+9%'], ['Avg response', s.avg + 's', 'zap', '#06b6d4', '-40%'],
    ];
    return k.map(([l, v, i, c, d]) => `<div class="kpi" style="--c:${c}"><div class="kpi-top"><div class="kpi-icon"><i data-lucide="${i}"></i></div>${d ? `<span class="kpi-delta ${d.startsWith('-') ? (l === 'Escalated' || l === 'Avg response' ? 'up' : 'down') : 'up'}">${d}</span>` : ''}</div><div class="kpi-label">${l}</div><div class="kpi-value" data-count="${parseFloat(v)}">${v}</div></div>`).join('');
  }
  function updateBadges() {
    const s = stats();
    $('#navInboxCount').textContent = D.tickets.length; $('#navApprovalCount').textContent = s.pending; $('#navEscCount').textContent = s.escalated;
  }

  // ---------- Charts ----------
  Chart.defaults.color = '#8a91a6'; Chart.defaults.borderColor = '#252a38'; Chart.defaults.font.family = 'Inter';
  const charts = {};
  function chart(id, cfg) { if (charts[id]) charts[id].destroy(); charts[id] = new Chart(document.getElementById(id), cfg); }
  const baseOpts = { responsive: true, maintainAspectRatio: false, plugins: { legend: { labels: { usePointStyle: true, boxWidth: 8 } } } };

  // ---------- Dashboard ----------
  function renderDashboard() {
    const s = stats();
    $('#kpis').innerHTML = kpiHTML(s);
    const totA = D.days.reduce((a, d) => a + d.automated, 0), totM = D.days.reduce((a, d) => a + d.manual, 0);
    $('#autoRate').textContent = (totA / (totA + totM) * 100).toFixed(1) + '%';
    chart('volumeChart', { type: 'bar', data: { labels: D.days.map(d => d.label), datasets: [
      { label: 'Automated', data: D.days.map(d => d.automated), backgroundColor: '#3b82f6', borderRadius: 6, stack: 's' },
      { label: 'Manual', data: D.days.map(d => d.manual), backgroundColor: '#3a4155', borderRadius: 6, stack: 's' }] },
      options: { ...baseOpts, scales: { x: { stacked: true, grid: { display: false } }, y: { stacked: true } } } });
    const counts = D.CATEGORIES.map(c => D.tickets.filter(t => t.category === c.id).length);
    chart('categoryChart', { type: 'doughnut', data: { labels: D.CATEGORIES.map(c => c.name), datasets: [{ data: counts, backgroundColor: D.CATEGORIES.map(c => c.color), borderWidth: 0 }] },
      options: { ...baseOpts, cutout: '68%', plugins: { legend: { position: 'right', labels: { usePointStyle: true, boxWidth: 8, font: { size: 11 } } } } } });
    const pc = {}; D.tickets.forEach(t => pc[t.product] = (pc[t.product] || 0) + 1);
    const top = Object.entries(pc).sort((a, b) => b[1] - a[1]).slice(0, 6); const max = top[0]?.[1] || 1;
    $('#productBars').innerHTML = top.map(([p, n]) => `<div class="pbar"><div class="pbar-top"><span>${esc(p)}</span><b>${n}</b></div><div class="pbar-track"><div class="pbar-fill" style="width:${n / max * 100}%"></div></div></div>`).join('');
    const S = B.live && B.stats ? { replies: B.stats.replies_30d, hours: +B.stats.hours_saved_30d, cost: +B.stats.ai_cost_30d, saved: +B.stats.money_saved_30d }
      : (() => { const replies = D.tickets.filter(t => t.status === 'resolved' && Date.now() - t.time < 30 * 86400000).length; const hours = replies * settings.minutesPerEmail / 60; const cost = replies * 0.01; return { replies, hours, cost, saved: hours * settings.repHourly - cost }; })();
    $('#savings').innerHTML = `<div class="saving-big">$${Math.round(S.saved).toLocaleString()}</div><p class="muted">Saved in the last 30 days${B.live ? '' : ' (demo)'}</p>
      <div style="margin-top:12px"><div class="saving-row"><span>Replies sent (30d)</span><b>${S.replies}</b></div>
      <div class="saving-row"><span>Hours of work saved</span><b>${S.hours.toFixed(1)}h</b></div>
      <div class="saving-row"><span>Rep rate used</span><b>$${settings.repHourly}/h × ${settings.minutesPerEmail} min/email</b></div>
      <div class="saving-row"><span>AI cost</span><b>$${S.cost.toFixed(2)}</b></div></div>`;
    renderFeed('#miniFeed', 7);
  }

  // ---------- Live feed simulation ----------
  const FEED_TYPES = {
    received: ['mail', 't-received'], ai: ['brain', 't-ai'], lookup: ['search', 't-lookup'], sent: ['send', 't-sent'], escalated: ['siren', 't-escalated'], draft: ['file-pen-line', 't-draft'],
  };
  function pushFeed(type, title, sub, t) { feed.unshift({ type, title, sub, time: Date.now(), ticket: t?.id }); if (feed.length > 200) feed.pop(); }
  function renderFeed(sel, limit = 100) {
    const el = $(sel); if (!el) return;
    const items = feed.filter(f => sel === '#miniFeed' || feedFilter === 'all' || f.type === feedFilter).slice(0, limit);
    el.innerHTML = items.map((f, i) => { const [ic, cls] = FEED_TYPES[f.type]; return `<li class="feed-item ${i === 0 && Date.now() - f.time < 2000 ? 'new' : ''}"><div class="feed-icon ${cls}"><i data-lucide="${ic}"></i></div><div class="feed-body"><div class="feed-title">${f.title}</div><div class="feed-sub">${esc(f.sub)}</div></div><div class="feed-time">${ago(f.time)}</div></li>`; }).join('') || '<li class="muted">Waiting for emails…</li>';
    icons();
  }
  document.querySelectorAll('#feedFilters .chip').forEach(c => c.onclick = () => { document.querySelectorAll('#feedFilters .chip').forEach(x => x.classList.remove('active')); c.classList.add('active'); feedFilter = c.dataset.f; renderFeed('#liveFeed'); });

  function simulateEmail() {
    const t = D.makeTicket(0); t.status = 'open'; D.tickets.unshift(t);
    const c = catOf(t.category);
    pushFeed('received', `Email received from ${t.customer.name}`, `"${t.subject}"`, t); refreshLive();
    if (paused) { pushFeed('draft', 'Queued. AI is paused', `${t.customer.name} · waiting for you`, t); refreshLive(true); return; }
    const stillOn = (fn) => () => { if (!paused) fn(); };
    setTimeout(stillOn(() => { pushFeed('ai', `Categorized: ${c.name}`, `Confidence ${(t.confidence * 100).toFixed(0)}% · sentiment ${t.sentiment}`, t); refreshLive(); }), 1200);
    setTimeout(stillOn(() => { pushFeed('lookup', `Found order #${t.order}`, `${t.product} · $${t.amount} · in transit, ETA Dec 24`, t); refreshLive(); }), 2400);
    setTimeout(() => {
      if (paused) { pushFeed('draft', 'Stopped. AI is paused', t.customer.name, t); refreshLive(true); return; }
      if (c.mode === 'draft' || c.action) { t.status = 'pending'; pushFeed('draft', `Draft ready for approval`, `${t.customer.name} · ${c.name}`, t); }
      else if (c.mode === 'human' || t.sentiment === 'angry') { t.status = 'escalated'; pushFeed('escalated', `Escalated to you: ${c.name}`, `${t.customer.name} · "${t.subject}"`, t); toast(`Escalated: ${t.customer.name}`, 'red', 'siren'); }
      else { t.status = 'resolved'; t.thread.push({ from: 'us', text: t.reply, time: new Date() }); pushFeed('sent', `Email sent to ${t.customer.name} (${t.responseSec}s)`, t.reply.split('\n').filter(Boolean)[1] || '', t); toast(`Email sent to ${t.customer.name}`, '', 'send'); }
      refreshLive(true);
    }, 3800);
  }
  let newSince = 0;
  function showNewPill(view) {
    let pill = $('#newPill');
    if (!pill) { pill = document.createElement('button'); pill.id = 'newPill'; pill.className = 'new-pill'; document.body.appendChild(pill); }
    pill.innerHTML = `<i data-lucide="arrow-up"></i>${newSince} new email${newSince === 1 ? '' : 's'} · tap to load`;
    pill.onclick = () => { newSince = 0; pill.remove(); render(document.querySelector('.view.active').id.replace('view-', '')); };
    icons();
  }
  function refreshLive(full) {
    updateBadges();
    const active = document.querySelector('.view.active').id.replace('view-', '');
    if (active === 'live') renderFeed('#liveFeed');
    if (active === 'dashboard') { renderFeed('#miniFeed', 7); if (full) $('#kpis').innerHTML = kpiHTML(stats()); icons(); }
    // Don't move the list under you: show a "new emails" button instead of re-rendering
    if (full && ['inbox', 'approvals', 'escalations', 'customers'].includes(active)) { newSince++; showNewPill(active); }
  }
  function seedFeed() {
    feed.length = 0;
    D.tickets.slice(0, 25).reverse().forEach(t => {
      pushFeed('received', `Email received from ${t.customer.name}`, `"${t.subject}"`, t);
      if (t.status === 'resolved') pushFeed('sent', `Email sent to ${t.customer.name} (${t.responseSec}s)`, t.reply.split('\n').filter(Boolean)[1] || '', t);
      if (t.status === 'escalated') pushFeed('escalated', `Escalated to you: ${catOf(t.category).name}`, t.customer.name, t);
      if (t.status === 'pending') pushFeed('draft', 'Draft ready for approval', t.customer.name, t);
    });
    feed.forEach((f, i) => f.time = Date.now() - i * 70000);
  }
  seedFeed();
  const simTimer = setInterval(() => { if (!B.live && window.Stores.current()?.id === 'demo' && Math.random() < .8) simulateEmail(); }, 25000);
  setInterval(() => { const a = document.querySelector('.view.active').id; if (a === 'view-live') renderFeed('#liveFeed'); }, 15000);

  // ---------- Inbox ----------
  const inboxF = { q: '', date: 'all', from: '', to: '', status: 'all', cat: 'all', page: 1, size: 10 };
  function pager(el, total, st, rerender) {
    const pages = Math.max(1, Math.ceil(total / st.size)); if (st.page > pages) st.page = pages;
    el.innerHTML = total <= st.size ? '' : `<button class="btn ghost sm" data-p="-1" ${st.page <= 1 ? 'disabled' : ''}><i data-lucide="chevron-left"></i>Prev</button><span>Page ${st.page} of ${pages}</span><button class="btn ghost sm" data-p="1" ${st.page >= pages ? 'disabled' : ''}>Next<i data-lucide="chevron-right"></i></button>`;
    el.querySelectorAll('[data-p]').forEach(b => b.onclick = () => { st.page += +b.dataset.p; rerender(); el.closest('.list-card').scrollTop = 0; window.scrollTo({ top: 0 }); });
  }
  const sizeSelect = (id) => `<select id="${id}" title="Per page"><option value="10">10 / page</option><option value="50">50 / page</option><option value="100">100 / page</option></select>`;
  function copy(text, label) {
    (navigator.clipboard?.writeText(text) || Promise.reject()).then(() => toast(`Copied ${label}: ${text}`, '', 'copy'))
      .catch(() => { const ta = document.createElement('textarea'); ta.value = text; document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove(); toast(`Copied ${label}: ${text}`, '', 'copy'); });
  }
  document.addEventListener('click', e => { const b = e.target.closest('[data-copy]'); if (b) { e.stopPropagation(); copy(b.dataset.copy, b.dataset.label); } });
  function inDate(t) {
    const age = Date.now() - t.time;
    if (inboxF.date === 'today') return new Date(t.time).toDateString() === new Date().toDateString();
    if (inboxF.date === '7') return age < 7 * 86400000;
    if (inboxF.date === '30') return age < 30 * 86400000;
    if (inboxF.date === 'custom') {
      if (inboxF.from && t.time < new Date(inboxF.from + 'T00:00')) return false;
      if (inboxF.to && t.time > new Date(inboxF.to + 'T23:59:59')) return false;
    }
    return true;
  }
  function renderInbox() {
    const bar = $('#inboxFilters');
    if (!bar.dataset.built) {
      bar.dataset.built = 1; bar.className = 'filters';
      bar.innerHTML = `<div class="search full"><i data-lucide="search"></i><input id="inboxQ" placeholder="Name, email, order #, words…"></div>
        <div class="filter-row">
          <select id="fDate"><option value="all">All dates</option><option value="today">Today</option><option value="7">Last 7 days</option><option value="30">Last 30 days</option><option value="custom">Pick dates…</option></select>
          <select id="fStatus"><option value="all">All status</option><option value="pending">Needs you</option><option value="escalated">Escalated</option><option value="resolved">Done</option></select>
          <select id="fCat"><option value="all">All types</option>${D.CATEGORIES.map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}</select>
          ${sizeSelect('fSize')}
        </div>
        <div class="filter-row" id="customDates" style="display:none"><input type="date" id="fFrom"><input type="date" id="fTo"></div>
        <div class="muted" id="inboxCount"></div>`;
      $('#inboxQ').oninput = e => { inboxF.q = e.target.value.toLowerCase(); renderInbox(); };
      $('#fDate').onchange = e => { inboxF.date = e.target.value; $('#customDates').style.display = inboxF.date === 'custom' ? 'flex' : 'none'; renderInbox(); };
      $('#fStatus').onchange = e => { inboxF.status = e.target.value; renderInbox(); };
      $('#fCat').onchange = e => { inboxF.cat = e.target.value; renderInbox(); };
      $('#fFrom').onchange = e => { inboxF.from = e.target.value; renderInbox(); };
      $('#fTo').onchange = e => { inboxF.to = e.target.value; renderInbox(); };
      $('#fSize').onchange = e => { inboxF.size = +e.target.value; renderInbox(); };
      bar.querySelectorAll('input,select').forEach(i => i.addEventListener(i.tagName === 'INPUT' && i.type !== 'date' ? 'input' : 'change', () => { inboxF.page = 1; }, true));
    }
    const q = inboxF.q || search;
    const list = D.tickets.filter(t => (inboxF.status === 'all' || t.status === inboxF.status) && (inboxF.cat === 'all' || t.category === inboxF.cat) && inDate(t) &&
      (!q || (t.customer.name + t.subject + t.order + t.customer.email + t.product + t.thread.map(m => m.text).join(' ')).toLowerCase().includes(q)));
    $('#inboxCount').textContent = `${list.length} email${list.length === 1 ? '' : 's'}`;
    pager($('#inboxPager'), list.length, inboxF, renderInbox);
    $('#ticketList').innerHTML = list.slice((inboxF.page - 1) * inboxF.size, inboxF.page * inboxF.size).map(t => { const c = catOf(t.category); return `<li class="ticket ${selectedTicket === t.id ? 'active' : ''}" data-id="${t.id}"><div class="ticket-top"><span class="ticket-name">${esc(t.customer.name)}</span><span class="feed-time">${fmtDate(t.time)}</span></div><div class="ticket-subj">${esc(t.subject)}</div><div class="ticket-tags"><span class="tag" style="color:${c.color}"><i data-lucide="${c.icon}"></i>${c.name}</span>${statusTag(t.status)}${t.thread.length > 1 ? `<span class="tag"><i data-lucide="messages-square"></i>${t.thread.length}</span>` : ''}</div></li>`; }).join('') || '<li class="muted" style="padding:12px">No emails match.</li>';
    document.querySelectorAll('#ticketList .ticket').forEach(el => el.onclick = () => { selectedTicket = el.dataset.id; renderInbox(); if (innerWidth < 820) $('#ticketDetail').scrollIntoView({ behavior: 'smooth' }); });
    const t = D.tickets.find(x => x.id === selectedTicket);
    $('#ticketDetail').innerHTML = t ? ticketDetail(t) : '<div class="empty"><i data-lucide="mail-open"></i><p>Tap an email to see the whole thread</p></div>';
    if (t) bindTicketActions(t, '#ticketDetail', renderInbox);
    icons();
  }
  const fmtDate = (d) => { d = new Date(d); const today = new Date().toDateString() === d.toDateString(); return today ? d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }); };
  const fmtFull = (d) => new Date(d).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const openThreads = new Set();
  function renderThread(t) {
    const msgs = t.thread, n = msgs.length, fromCust = msgs.filter(m => m.from === 'customer').length;
    const last = msgs[n - 1], expanded = openThreads.has(t.id) || n <= 4;
    const waiting = last.from === 'customer';
    const summary = `<div class="thread-summary">
      <div class="ts-item"><i data-lucide="mail"></i><b>${n}</b> message${n === 1 ? '' : 's'}</div>
      <div class="ts-item"><i data-lucide="user"></i>${fromCust} from customer</div>
      <div class="ts-item"><i data-lucide="reply"></i>${n - fromCust} from you</div>
      <div class="ts-item"><i data-lucide="calendar"></i>Started ${fmtDate(msgs[0].time)}</div>
      <div class="ts-status ${waiting ? 'wait' : 'ok'}"><i data-lucide="${waiting ? 'hourglass' : 'check-circle-2'}"></i>${waiting ? 'Waiting on you' : 'You replied last'}</div>
      ${n > 4 ? `<button class="ts-toggle" data-thread-toggle="${t.id}">${expanded ? 'Collapse' : 'Expand all'}</button>` : ''}</div>`;
    const card = (m, i) => {
      const us = m.from === 'us';
      return `<div class="tmsg ${us ? 'us' : 'cust'} ${i === n - 1 ? 'latest' : ''}">
        <div class="tmsg-dot">${us ? '<i data-lucide="store"></i>' : initials(t.customer.name)}</div>
        <div class="tmsg-card"><div class="tmsg-head"><b>${us ? 'You · Presela' : esc(t.customer.name)}</b>${i === n - 1 ? '<span class="tag blue">Latest</span>' : ''}<span class="tmsg-num">#${i + 1}</span><span class="tmsg-time">${fmtFull(m.time)}</span></div>
        <p>${esc(m.text)}</p></div></div>`;
    };
    let items = [], lastDay = '';
    const sep = (m) => { const d = new Date(m.time).toDateString(); if (d === lastDay) return ''; lastDay = d; return `<div class="tday"><span>${new Date(m.time).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}</span></div>`; };
    if (expanded) msgs.forEach((m, i) => items.push(sep(m) + card(m, i)));
    else {
      items.push(sep(msgs[0]) + card(msgs[0], 0));
      items.push(`<button class="tcollapsed" data-thread-toggle="${t.id}"><i data-lucide="chevrons-up-down"></i>Show ${n - 3} earlier message${n - 3 === 1 ? '' : 's'}</button>`);
      lastDay = '';
      [n - 2, n - 1].forEach(i => items.push(sep(msgs[i]) + card(msgs[i], i)));
    }
    return summary + `<div class="tline">${items.join('')}</div>`;
  }
  document.addEventListener('click', e => { const b = e.target.closest('[data-thread-toggle]'); if (!b) return; const id = b.dataset.threadToggle; openThreads.has(id) ? openThreads.delete(id) : openThreads.add(id); const v = document.querySelector('.view.active').id; v === 'view-customers' ? renderCustomers() : renderInbox(); });
  function actionBox(t) {
    const c = catOf(t.category);
    if (!c.action) return '';
    if (t.actionDone) return `<div class="action-box done"><i data-lucide="check-circle-2"></i><div><b>Done:</b> ${esc(c.action)}</div></div>`;
    return `<div class="action-box"><i data-lucide="hand"></i><div style="flex:1"><div class="muted" style="font-size:11px">AI suggests · nothing happens until you click</div><b>${esc(c.action)}</b>${/refund/i.test(c.action) ? ` · $${t.amount}` : ''}</div><button class="btn amber" data-act="action"><i data-lucide="mouse-pointer-click"></i>Take action</button></div>`;
  }
  function ticketDetail(t) {
    const c = catOf(t.category);
    const copyBtn = (v, l) => `<button class="copy" data-copy="${esc(v)}" data-label="${l}"><span>${esc(v)}</span><i data-lucide="copy"></i></button>`;
    return `<div class="thread-head"><h3>${esc(t.subject)}</h3><div class="row gap" style="flex-wrap:wrap;margin-top:6px"><span class="tag" style="color:${c.color}"><i data-lucide="${c.icon}"></i>${c.name}</span>${statusTag(t.status)}</div></div>
      <div class="copy-row">${copyBtn(t.customer.name, 'name')}${copyBtn('#' + t.order, 'order')}${copyBtn(t.customer.email, 'email')}</div>
      ${renderThread(t)}
      ${t.status !== 'resolved' ? `${actionBox(t)}
      <div class="reply-box"><div class="muted" style="font-size:12px;margin-bottom:6px"><i data-lucide="sparkles" class="ic"></i> AI drafted this reply. Edit if needed.</div>
        <textarea rows="7" class="reply-edit">${esc(t.reply)}</textarea>
        <div class="approval-actions"><button class="btn green" data-act="send"><i data-lucide="send"></i>Send reply</button><button class="btn ghost" data-act="teach"><i data-lucide="graduation-cap"></i>Send & teach AI</button><button class="btn red" data-act="reject"><i data-lucide="x"></i>Skip</button></div></div>` : actionBox(t)}`;
  }
  function bindTicketActions(t, root, rerender) {
    const r = $(root);
    r.querySelectorAll('[data-act]').forEach(b => b.onclick = async () => {
      if (b.dataset.act === 'action') {
        const c = catOf(t.category);
        const ok = await modal({ title: c.action, icon: /refund/i.test(c.action) ? 'badge-dollar-sign' : /cancel/i.test(c.action) ? 'crown' : 'mouse-pointer-click', tone: 'amber', confirm: 'Yes, do it', body: 'This only runs because you clicked. Double-check before confirming.',
          details: [['Customer', t.customer.name], ['Order', '#' + t.order], ...(/refund/i.test(c.action) ? [['Amount', '$' + t.amount]] : [])] });
        if (!ok) return;
        if (B.live) { B.act(t.id, 'run_suggested').then(r => { if (r?.status === 'manual') toast(r.detail, 'red', 'hand'); return B.refreshTicket(t.id, D); }).then(() => { toast(`Done: ${c.action}`, '', 'check-circle'); rerender(); }).catch(err => toast(err.message, 'red', 'alert-triangle')); return; }
        t.actionDone = true; pushFeed('lookup', `Action taken: ${c.action}`, `${t.customer.name} · #${t.order}`, t); toast(`Done: ${c.action}`, '', 'check-circle'); rerender(); return;
      }
      const ta = r.querySelector('.reply-edit'); if (ta) t.reply = ta.value;
      if (b.dataset.act === 'reject' && !(await modal({ title: 'Skip this email?', body: 'No reply will be sent. It will be marked done.', icon: 'x-circle', tone: 'red', confirm: 'Skip email' }))) return;
      if (B.live) {
        const type = b.dataset.act === 'reject' ? 'skip' : 'send_reply';
        B.act(t.id, type, { body: t.reply, teach: b.dataset.act === 'teach' }).then(() => B.refreshTicket(t.id, D)).then(() => { toast(type === 'skip' ? 'Skipped' : `Email sent to ${t.customer.name}`, '', 'send'); updateBadges(); rerender(); }).catch(err => toast(err.message, 'red', 'alert-triangle'));
        return;
      }
      if (b.dataset.act === 'reject') { t.status = 'resolved'; toast('Skipped, no email sent', 'red', 'x'); }
      else {
        t.status = 'resolved'; t.thread.push({ from: 'us', text: t.reply, time: new Date() });
        pushFeed('sent', `Email sent to ${t.customer.name}`, t.reply.split('\n').filter(Boolean)[1] || '', t);
        if (b.dataset.act === 'teach') { catOf(t.category).example = t.reply; saveCats(); toast('Sent & saved as a training example', '', 'graduation-cap'); }
        else toast(`Email sent to ${t.customer.name}`, '', 'send');
      }
      updateBadges(); rerender();
    });
  }

  // ---------- Approvals / Escalations ----------
  function cardList(sel, status, emptyMsg) {
    const list = D.tickets.filter(t => t.status === status);
    $(sel).innerHTML = list.map(t => { const c = catOf(t.category); return `<div class="approval" data-id="${t.id}">
      <div class="approval-head"><div class="avatar" style="background:${t.customer.color}">${initials(t.customer.name)}</div><div style="flex:1"><b>${esc(t.customer.name)}</b> <span class="muted">· ${esc(t.subject)}</span><div class="ticket-tags"><span class="tag" style="color:${c.color}"><i data-lucide="${c.icon}"></i>${c.name}</span><span class="tag">#${t.order}</span><span class="tag">${ago(t.time)}</span></div></div>
      <div style="text-align:right"><div class="muted" style="font-size:11px">AI confidence</div><div class="confidence"><div style="width:${t.confidence * 100}%"></div></div></div></div>
      <div class="msg" style="margin-bottom:8px"><p>${esc(t.body)}</p></div>
      <textarea rows="5" class="reply-edit">${esc(t.reply)}</textarea>
      <div class="approval-actions"><button class="btn green" data-act="send"><i data-lucide="send"></i>${status === 'escalated' ? 'Send reply' : 'Approve & send'}</button><button class="btn ghost" data-act="teach"><i data-lucide="graduation-cap"></i>Send & teach AI</button>${c.action && !t.actionDone ? `<button class="btn amber" data-open="${t.id}"><i data-lucide="hand"></i>Open to take action</button>` : ''}${status === 'pending' ? '<button class="btn red" data-act="reject"><i data-lucide="x"></i>Reject</button>' : ''}</div></div>`; }).join('') || `<div class="empty" style="padding:40px"><i data-lucide="party-popper"></i><p>${emptyMsg}</p></div>`;
    document.querySelectorAll(sel + ' .approval').forEach(card => { const t = D.tickets.find(x => x.id === card.dataset.id);
      card.querySelector('.approval-head').style.cursor = 'pointer'; card.querySelector('.approval-head').onclick = () => { selectedTicket = t.id; go('inbox'); };
      card.querySelectorAll('[data-act]').forEach(b => b.onclick = () => { t.reply = card.querySelector('.reply-edit').value;
        if (B.live) { const type = b.dataset.act === 'reject' ? 'skip' : 'send_reply'; b.disabled = true;
          return B.act(t.id, type, { body: t.reply, teach: b.dataset.act === 'teach' }).then(() => B.refreshTicket(t.id, D)).then(() => { toast(type === 'skip' ? 'Skipped' : `Email sent to ${t.customer.name}`, '', 'send'); updateBadges(); cardList(sel, status, emptyMsg); }).catch(err => { b.disabled = false; toast(err.message, 'red', 'alert-triangle'); }); }
        if (b.dataset.act === 'reject') { t.status = 'escalated'; toast('Moved to escalations', 'red', 'x'); }
        else { t.status = 'resolved'; t.thread.push({ from: 'us', text: t.reply, time: new Date() }); pushFeed('sent', `Email sent to ${t.customer.name} (approved)`, t.reply.split('\n').filter(Boolean)[1] || '', t);
          if (b.dataset.act === 'teach') { catOf(t.category).example = t.reply; saveCats(); toast('Sent & AI learned from your edit', '', 'graduation-cap'); } else toast(`Email sent to ${t.customer.name}`, '', 'send'); }
        updateBadges(); cardList(sel, status, emptyMsg); });
      const ob = card.querySelector('[data-open]'); if (ob) ob.onclick = () => { selectedTicket = t.id; go('inbox'); }; });
    icons();
  }
  $('#approveAll').onclick = async () => { const n = D.tickets.filter(t => t.status === 'pending').length; if (!n) return toast('Nothing to approve');
    if (!(await modal({ title: `Send all ${n} drafts?`, body: 'Every draft goes out as written. Actions like refunds or cancels are NOT run.', icon: 'check-check', tone: 'green', confirm: `Send ${n} emails` }))) return;
    const p = D.tickets.filter(t => t.status === 'pending'); p.forEach(t => { t.status = 'resolved'; pushFeed('sent', `Email sent to ${t.customer.name} (approved)`, '', t); }); toast(`${p.length} emails sent`, '', 'send'); updateBadges(); render('approvals'); };

  // ---------- Customers ----------
  const custF = { q: '', page: 1, size: 10, open: null };
  function renderCustomers() {
    const bar = $('#customerFilters');
    if (!bar.dataset.built) {
      bar.dataset.built = 1;
      bar.innerHTML = `<div class="search full"><i data-lucide="search"></i><input id="custQ" placeholder="Look up name, email or order #"></div>
        <div class="filter-row"><select id="custSort"><option value="recent">Most recent</option><option value="most">Most emails</option><option value="name">Name A–Z</option></select>${sizeSelect('custSize')}</div><div class="muted" id="custCount"></div>`;
      $('#custQ').oninput = e => { custF.q = e.target.value.toLowerCase(); custF.page = 1; renderCustomers(); };
      $('#custSort').onchange = () => { custF.page = 1; renderCustomers(); };
      $('#custSize').onchange = e => { custF.size = +e.target.value; custF.page = 1; renderCustomers(); };
    }
    const map = {};
    D.tickets.forEach(t => { const c = (map[t.customer.email] ||= { ...t.customer, tickets: [] }); c.tickets.push(t); });
    Object.values(map).forEach(c => { c.tickets.sort((a, b) => b.time - a.time); c.last = c.tickets[0].time; c.msgCount = c.tickets.reduce((a, t) => a + t.thread.length, 0); });
    const q = custF.q || search, sort = $('#custSort').value;
    const list = Object.values(map).filter(c => !q || (c.name + c.email + c.tickets.map(t => t.order + t.subject).join(' ')).toLowerCase().includes(q))
      .sort((a, b) => sort === 'most' ? b.tickets.length - a.tickets.length : sort === 'name' ? a.name.localeCompare(b.name) : b.last - a.last);
    $('#custCount').textContent = `${list.length} customer${list.length === 1 ? '' : 's'}`;
    pager($('#customerPager'), list.length, custF, renderCustomers);
    $('#customerList').innerHTML = list.slice((custF.page - 1) * custF.size, custF.page * custF.size).map(c => `<li class="ticket ${selectedCustomer === c.email ? 'active' : ''}" data-e="${esc(c.email)}"><div class="row gap"><div class="avatar" style="background:${c.color}">${initials(c.name)}</div><div style="flex:1;min-width:0"><div class="ticket-top"><span class="ticket-name">${esc(c.name)}</span><span class="feed-time">${fmtDate(c.last)}</span></div><div class="ticket-subj muted">${esc(c.tickets[0].subject)}</div></div></div><div class="ticket-tags"><span class="tag blue"><i data-lucide="mail"></i>${c.msgCount} emails</span><span class="tag"><i data-lucide="messages-square"></i>${c.tickets.length} thread${c.tickets.length === 1 ? '' : 's'}</span>${c.tickets.some(t => t.status === 'pending' || t.status === 'escalated') ? '<span class="tag amber">Needs you</span>' : ''}</div></li>`).join('') || '<li class="muted" style="padding:12px">No customers match.</li>';
    document.querySelectorAll('#customerList .ticket').forEach(el => el.onclick = () => { selectedCustomer = el.dataset.e; custF.open = null; renderCustomers(); if (innerWidth < 820) $('#customerDetail').scrollIntoView({ behavior: 'smooth' }); });
    const c = map[selectedCustomer], det = $('#customerDetail');
    if (!c) { det.innerHTML = '<div class="empty"><i data-lucide="user"></i><p>Select a customer</p></div>'; return icons(); }
    const open = c.tickets.find(t => t.id === custF.open);
    if (open) {
      det.innerHTML = `<button class="btn ghost sm" id="custBack" style="margin-bottom:12px"><i data-lucide="arrow-left"></i>All threads for ${esc(c.first || c.name)}</button>` + ticketDetail(open);
      $('#custBack').onclick = () => { custF.open = null; renderCustomers(); };
      bindTicketActions(open, '#customerDetail', renderCustomers);
      return icons();
    }
    const copyBtn = (v, l) => `<button class="copy" data-copy="${esc(v)}" data-label="${l}"><span>${esc(v)}</span><i data-lucide="copy"></i></button>`;
    const orders = [...new Set(c.tickets.map(t => t.order).filter(o => o && o !== '—'))];
    det.innerHTML = `<div class="row gap" style="margin-bottom:14px"><div class="avatar" style="background:${c.color};width:56px;height:56px;font-size:18px">${initials(c.name)}</div><div><h3>${esc(c.name)}</h3><p class="muted">Customer since ${fmtDate(c.tickets[c.tickets.length - 1].time)}</p></div></div>
      <div class="copy-row">${copyBtn(c.name, 'name')}${copyBtn(c.email, 'email')}${orders.map(o => copyBtn('#' + o, 'order')).join('')}</div>
      <div class="context-box"><div class="ctx"><div class="ctx-l"><i data-lucide="mail"></i>Total emails</div><div class="ctx-v">${c.msgCount}</div></div><div class="ctx"><div class="ctx-l"><i data-lucide="messages-square"></i>Threads</div><div class="ctx-v">${c.tickets.length}</div></div><div class="ctx"><div class="ctx-l"><i data-lucide="shopping-bag"></i>Orders</div><div class="ctx-v">${orders.length}</div></div></div>
      <h3 style="margin:8px 0 10px">Email threads</h3>
      <ul class="ticket-list">${c.tickets.map(t => { const cat = catOf(t.category); const lastMsg = t.thread[t.thread.length - 1]; return `<li class="ticket thread-row" data-id="${t.id}"><div class="ticket-top"><span class="ticket-name">${esc(t.subject)}</span><span class="feed-time">${fmtDate(t.time)}</span></div><div class="ticket-subj muted">${lastMsg.from === 'us' ? 'You: ' : ''}${esc(lastMsg.text.replace(/\s+/g, ' '))}</div><div class="ticket-tags"><span class="tag" style="color:${cat.color}"><i data-lucide="${cat.icon}"></i>${cat.name}</span>${statusTag(t.status)}<span class="tag"><i data-lucide="mail"></i>${t.thread.length}</span>${t.order && t.order !== '—' ? `<span class="tag">#${t.order}</span>` : ''}</div></li>`; }).join('')}</ul>`;
    det.querySelectorAll('.thread-row').forEach(el => el.onclick = () => { custF.open = el.dataset.id; renderCustomers(); det.scrollTop = 0; });
    icons();
  }

  // ---------- Analytics ----------
  function renderAnalytics() {
    const s = stats();
    $('#kpis2').innerHTML = [['AI resolution rate', s.autoRate.toFixed(0) + '%', 'bot', '#22c55e'], ['CSAT', '4.7 / 5', 'star', '#f59e0b'], ['Refunds (7d)', '$' + (D.tickets.filter(t => t.category === 'refund').length * 14.95).toFixed(0), 'rotate-ccw', '#06b6d4'], ['VIP cancels (7d)', D.tickets.filter(t => t.category === 'cancel_vip').length, 'crown', '#a855f7'], ['Chargebacks prevented', D.tickets.filter(t => t.category === 'chargeback').length, 'shield-check', '#3b82f6'], ['Repeat contacts', '6%', 'repeat', '#ef4444']]
      .map(([l, v, i, c]) => `<div class="kpi" style="--c:${c}"><div class="kpi-top"><div class="kpi-icon"><i data-lucide="${i}"></i></div></div><div class="kpi-label">${l}</div><div class="kpi-value">${v}</div></div>`).join('');
    const labels = D.days.map(d => d.label);
    chart('responseChart', { type: 'line', data: { labels, datasets: [{ label: 'Seconds', data: labels.map((_, i) => 60 - i * 3 + Math.random() * 8), borderColor: '#06b6d4', backgroundColor: 'rgba(6,182,212,.15)', fill: true, tension: .4, pointRadius: 0 }] }, options: { ...baseOpts, plugins: { legend: { display: false } } } });
    chart('csatChart', { type: 'line', data: { labels, datasets: [{ label: 'CSAT', data: labels.map((_, i) => 4.2 + i * 0.04 + Math.random() * .1), borderColor: '#f59e0b', backgroundColor: 'rgba(245,158,11,.15)', fill: true, tension: .4, pointRadius: 0 }] }, options: { ...baseOpts, plugins: { legend: { display: false } }, scales: { y: { min: 3.5, max: 5 } } } });
    const hours = Array.from({ length: 24 }, (_, h) => Math.round(4 + 10 * Math.exp(-((h - 19) ** 2) / 18) + 5 * Math.exp(-((h - 10) ** 2) / 10)));
    chart('hourChart', { type: 'bar', data: { labels: hours.map((_, h) => (h % 12 || 12) + (h < 12 ? 'a' : 'p')), datasets: [{ data: hours, backgroundColor: '#a855f7', borderRadius: 4 }] }, options: { ...baseOpts, plugins: { legend: { display: false } }, scales: { x: { grid: { display: false } } } } });
    chart('refundChart', { type: 'bar', data: { labels, datasets: [{ label: 'Refunds', data: labels.map(() => Math.floor(Math.random() * 4)), backgroundColor: '#06b6d4', borderRadius: 4 }, { label: 'VIP cancels', data: labels.map(() => 2 + Math.floor(Math.random() * 6)), backgroundColor: '#a855f7', borderRadius: 4 }] }, options: { ...baseOpts, scales: { x: { grid: { display: false } } } } });
    icons();
  }

  // ---------- Playbook ----------
  function saveCats() { store.set('categories_v2', D.CATEGORIES.map(({ id, name, icon, color, mode, rule, example }) => ({ id, name, icon, color, mode, rule, example }))); }
  function renderPlaybook() {
    $('#playbookList').innerHTML = D.CATEGORIES.map(c => `<div class="rule" data-id="${c.id}">
      <div><div class="rule-name"><span class="auto-icon" style="color:${c.color}"><i data-lucide="${c.icon}"></i></span><input type="text" class="f-name" value="${esc(c.name)}"></div>
        <p class="muted" style="margin-top:10px">${D.tickets.filter(t => t.category === c.id).length} emails this week</p></div>
      <div><label>Rule</label><textarea rows="5" class="f-rule">${esc(c.rule)}</textarea></div>
      <div><label>Example reply</label><textarea rows="5" class="f-ex">${esc(c.example)}</textarea></div></div>`).join('');
    document.querySelectorAll('.rule').forEach(r => r.querySelectorAll('input,textarea').forEach(i => i.onchange = () => {
      const c = catOf(r.dataset.id); c.name = r.querySelector('.f-name').value; c.rule = r.querySelector('.f-rule').value; c.example = r.querySelector('.f-ex').value; saveCats(); if (B.live) B.savePlaybook(B.storeId, c); toast('Playbook saved', '', 'save');
    }));
    icons();
  }
  $('#addRule').onclick = async () => { const n = await modal({ title: 'New email type', body: 'The AI will start sorting emails into this type.', icon: 'tag', confirm: 'Add type', input: 'e.g. Wholesale inquiry' }); if (!n) return; D.CATEGORIES.push({ id: 'c' + Date.now(), name: n, icon: 'tag', color: '#8b5cf6', mode: 'draft', rule: '', example: 'Hi {first_name},\n\n\n\nPresela Support' }); saveCats(); renderPlaybook(); };

  // ---------- Automations ----------
  function renderAutomations() {
    $('#autoList').innerHTML = '<div class="action-box" style="margin-bottom:6px"><i data-lucide="shield-check"></i><div>Everything starts on <b>Draft</b>. Refunds, cancels, replacements and chargeback refunds <b>never run automatically</b>. You press Take action.</div></div>' + D.CATEGORIES.map(c => `<div class="auto-row"><div class="auto-icon" style="color:${c.color}"><i data-lucide="${c.icon}"></i></div><div class="auto-meta"><b>${esc(c.name)}</b><p class="muted">${c.mode === 'auto' ? 'AI sends the reply on its own' : c.mode === 'draft' ? 'AI drafts, you click send' : 'Always goes to you'}${c.action ? ' · <span style="color:var(--amber)">Action (' + esc(c.action) + ') always needs your click</span>' : ''}</p></div>
      <div class="seg" data-id="${c.id}">${['auto', 'draft', 'human'].map(m => `<button data-m="${m}" class="${c.mode === m ? 'active' : ''}">${{ auto: 'Auto-send', draft: 'Draft', human: 'Human' }[m]}</button>`).join('')}</div></div>`).join('');
    document.querySelectorAll('.seg').forEach(s => s.querySelectorAll('button').forEach(b => b.onclick = () => { const c = catOf(s.dataset.id); c.mode = b.dataset.m; saveCats(); if (B.live) B.savePlaybook(B.storeId, c); renderAutomations(); toast(`${c.name} → ${b.textContent}`, '', 'workflow'); }));
    icons();
  }

  // ---------- Integrations ----------
  function renderIntegrations() {
    const ints = [
      ['Atomic Mail', 'Reads and sends every email for the store.', 'mail', '#3b82f6', 'Next'],
      ['AI model', 'Claude / Grok API. Categorizes, drafts and writes replies.', 'brain', '#a855f7', 'Next'],
      ['Shopify', 'Order lookups, refunds, address changes, cancels.', 'shopping-bag', '#22c55e', 'Next'],
      ['ParcelPanel', 'Live tracking status and ETAs.', 'truck', '#06b6d4', 'Next'],
      ['Reign CRM', 'VIP membership lookups and instant cancels.', 'crown', '#f59e0b', 'Next'],
      ['Supabase', 'Database + realtime live feed.', 'database', '#22c55e', 'Next'],
      ['Phone alerts', 'Push / SMS when something is escalated.', 'bell-ring', '#ef4444', 'Later'],
      ['Chargeback alerts', 'Ethoca / Verifi alerts once BIN & CAID arrive. Flags only, you decide.', 'shield-alert', '#ef4444', 'Later'],
      ['Facebook & Instagram DMs', 'Answer comments and DMs with the same playbook.', 'message-circle', '#3b82f6', 'Later'],
    ];
    $('#intGrid').innerHTML = ints.map(([n, d, i, c, s]) => `<div class="int"><div class="int-top"><div class="int-logo" style="background:color-mix(in srgb, ${c} 18%, transparent);color:${c}"><i data-lucide="${i}"></i></div><div style="flex:1"><b>${n}</b></div><span class="tag ${s === 'Next' ? 'amber' : ''}">${s === 'Next' ? 'Phase 1' : 'Phase 2'}</span></div><p class="muted">${d}</p><button class="btn ghost sm" data-goto="stores"><i data-lucide="plug"></i>${['Atomic Mail', 'AI model', 'Shopify', 'Reign CRM'].includes(n) ? 'Set up in Stores' : 'Coming later'}</button></div>`).join('');
    icons();
  }

  // ---------- Settings ----------
  function renderSettings() {
    const f = [['repHourly', 'Rep hourly rate ($/h)', 'Money saved = hours saved × this rate − AI cost.', 'number'],
      ['minutesPerEmail', 'Minutes a human takes per email', 'Used for hours-saved.', 'number'], ['escalatePhone', 'Escalation phone number', 'Gets a text for chargebacks and angry customers.', 'text'],
      ['signature', 'Email signature', 'Added to every reply.', 'text'], ['tone', 'Reply tone', 'How the AI should sound.', 'select']];
    $('#settingsForm').innerHTML = f.map(([k, l, p, type]) => `<div class="setting"><label>${l}</label><p>${p}</p>${type === 'select' ? `<select data-k="${k}">${['Friendly & short', 'Professional', 'Warm & detailed'].map(o => `<option ${settings[k] === o ? 'selected' : ''}>${o}</option>`).join('')}</select>` : `<input type="${type}" data-k="${k}" value="${esc(settings[k])}">`}</div>`).join('');
    document.querySelectorAll('#settingsForm [data-k]').forEach(i => i.onchange = () => { settings[i.dataset.k] = i.type === 'number' ? +i.value : i.value; store.set('settings', settings); window.Stores.saveSettings(settings); toast('Settings saved', '', 'save'); });
  }

  function render(view) {
    ({ dashboard: renderDashboard, live: () => renderFeed('#liveFeed'), inbox: renderInbox, approvals: () => cardList('#approvalList', 'pending', 'All caught up. No drafts waiting.'),
      escalations: () => cardList('#escList', 'escalated', 'Nothing needs you right now.'), customers: renderCustomers, analytics: renderAnalytics, playbook: renderPlaybook,
      automations: renderAutomations, integrations: renderIntegrations, settings: renderSettings, stores: () => window.Stores.onShow() }[view] || (() => {}))();
    updateBadges(); icons();
  }

  window.App = { pushFeed, refreshLive, render, toast };

  // ---------- Stores: load one store's data at a time ----------
  const demoBackup = { tickets: D.tickets.slice(), days: D.days.map(d => ({ ...d })), cats: JSON.parse(JSON.stringify(D.CATEGORIES)) };
  const blankDays = () => Array.from({ length: 14 }, (_, i) => ({ label: new Date(Date.now() - (13 - i) * 86400000).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }), automated: 0, manual: 0 }));
  const setCats = (cats) => { D.CATEGORIES.length = 0; JSON.parse(JSON.stringify(cats)).forEach(c => D.CATEGORIES.push(c)); };
  let loadSeq = 0;
  async function loadStore(st) {
    const my = ++loadSeq;
    selectedTicket = null; selectedCustomer = null; newSince = 0; $('#newPill')?.remove(); inboxF.page = 1;
    if (!st) { D.tickets.length = 0; feed.length = 0; $('#aiStatusSub').textContent = 'Add a store to begin'; render(document.querySelector('.view.active').id.replace('view-', '')); return; }
    Object.assign(settings, { repHourly: +st.rep_hourly_rate || 17, minutesPerEmail: +st.minutes_per_email || 4, escalatePhone: st.escalate_phone || '', signature: st.signature || 'Support', tone: st.tone || 'Friendly & short' });
    setPausedUI(!!st.paused, false);
    if (B.enabled) {
      $('#aiStatusSub').textContent = 'Loading ' + st.name + '…';
      try {
        await B.loadAll(D, st.id); if (my !== loadSeq) return;
        feed.length = 0;
        (B.events || []).slice().reverse().forEach(e => { pushFeed(e.type, e.title, e.sub || '', null); feed[0].time = new Date(e.created_at).getTime(); });
        B.subscribe(st.id, async (e) => { if (st.id !== window.Stores.current()?.id) return; pushFeed(e.type, e.title, e.sub || '', null); if (e.ticket_id) await B.refreshTicket(e.ticket_id, D); refreshLive(true); if (e.type === 'escalated') toast(e.title, 'red', 'siren'); });
        $('#aiStatusSub').textContent = 'Live · ' + st.name;
      } catch (err) { console.error(err); $('#aiStatusSub').textContent = 'Supabase error'; toast('Supabase: ' + err.message, 'red', 'alert-triangle'); D.tickets.length = 0; feed.length = 0; }
    } else if (st.id === 'demo') {
      D.tickets.splice(0, D.tickets.length, ...demoBackup.tickets); D.days.splice(0, D.days.length, ...demoBackup.days); setCats(demoBackup.cats); seedFeed();
      $('#aiStatusSub').textContent = 'Demo mode · simulated data';
    } else {
      D.tickets.length = 0; D.days.splice(0, D.days.length, ...blankDays()); setCats(demoBackup.cats); feed.length = 0;
      $('#aiStatusSub').textContent = 'Demo mode · new store, no emails yet';
    }
    render(document.querySelector('.view.active').id.replace('view-', ''));
  }
  window.Stores.onChange((st) => loadStore(st));
  if (B.enabled) { D.tickets.length = 0; D.days.splice(0, D.days.length, ...blankDays()); feed.length = 0; }   // never flash demo data in live mode
  render('dashboard');
  window.Stores.init().then(() => loadStore(window.Stores.current())).catch(err => { console.error(err); $('#aiStatusSub').textContent = 'Supabase error'; toast('Supabase: ' + err.message, 'red', 'alert-triangle'); });
})();
