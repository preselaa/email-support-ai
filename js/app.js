(() => {
  const D = window.SUPPORT_DATA;
  const store = {
    get(k, d) { try { return JSON.parse(localStorage.getItem('psa_' + k)) ?? d; } catch { return d; } },
    set(k, v) { try { localStorage.setItem('psa_' + k, JSON.stringify(v)); } catch {} },
  };
  const savedCats = store.get('categories', null);
  if (savedCats) savedCats.forEach(s => { const c = D.CATEGORIES.find(x => x.id === s.id); if (c) Object.assign(c, s); else D.CATEGORIES.push(s); });
  const settings = Object.assign({ refundLimit: 20, repSalary: 2800, minutesPerEmail: 4, escalatePhone: '', signature: 'Presela Support', tone: 'Friendly & short', businessHoursOnly: false, autoTagVIP: true }, store.get('settings', {}));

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
    integrations: ['Integrations', 'Connect email, store, tracking and payments.'], settings: ['Settings', 'Guardrails and limits.'],
  };
  function go(view) {
    document.querySelectorAll('.nav-item').forEach(n => n.classList.toggle('active', n.dataset.view === view));
    document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id === 'view-' + view));
    $('#viewTitle').textContent = TITLES[view][0]; $('#viewSub').textContent = TITLES[view][1];
    $('#sidebar').classList.remove('open');
    render(view);
  }
  document.querySelectorAll('.nav-item').forEach(n => n.addEventListener('click', () => go(n.dataset.view)));
  document.addEventListener('click', e => { const g = e.target.closest('[data-goto]'); if (g) go(g.dataset.goto); });
  $('#menuBtn').onclick = () => $('#sidebar').classList.toggle('open');
  $('#globalSearch').oninput = (e) => { search = e.target.value.toLowerCase(); if (!document.querySelector('#view-inbox.active')) go('inbox'); else renderInbox(); };
  $('#pauseBtn').onclick = () => {
    paused = !paused;
    $('#pauseBtn').innerHTML = paused ? '<i data-lucide="play"></i><span>Resume AI</span>' : '<i data-lucide="pause"></i><span>Pause AI</span>';
    document.querySelector('.ai-status').classList.toggle('paused', paused);
    document.querySelector('.ai-status b').textContent = paused ? 'AI Agent Paused' : 'AI Agent Online';
    toast(paused ? 'AI paused. Emails will queue as drafts.' : 'AI resumed.', paused ? 'red' : '', paused ? 'pause' : 'play'); icons();
  };

  function toast(msg, cls = '', icon = 'check-circle') {
    const t = document.createElement('div'); t.className = 'toast ' + cls; t.innerHTML = `<i data-lucide="${icon}"></i><span>${msg}</span>`;
    $('#toasts').appendChild(t); icons(); setTimeout(() => t.remove(), 3500);
  }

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
    const monthEmails = totA * 2.1, hours = monthEmails * settings.minutesPerEmail / 60;
    $('#savings').innerHTML = `<div class="saving-big">$${settings.repSalary.toLocaleString()}/mo</div><p class="muted">Saved by not hiring a rep</p>
      <div style="margin-top:12px"><div class="saving-row"><span>Emails handled (30d est.)</span><b>${Math.round(monthEmails)}</b></div>
      <div class="saving-row"><span>Hours of work saved</span><b>${Math.round(hours)}h</b></div>
      <div class="saving-row"><span>AI cost (est.)</span><b>$${(monthEmails * 0.01).toFixed(0)}</b></div></div>`;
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
    setTimeout(() => { pushFeed('ai', `Categorized: ${c.name}`, `Confidence ${(t.confidence * 100).toFixed(0)}% · sentiment ${t.sentiment}`, t); refreshLive(); }, 1200);
    setTimeout(() => { pushFeed('lookup', `Found order #${t.order}`, `${t.product} · $${t.amount} · in transit, ETA Dec 24`, t); refreshLive(); }, 2400);
    setTimeout(() => {
      if (paused || c.mode === 'draft') { t.status = 'pending'; pushFeed('draft', `Draft ready for approval`, `${t.customer.name} · ${c.name}`, t); }
      else if (c.mode === 'human' || t.sentiment === 'angry') { t.status = 'escalated'; pushFeed('escalated', `Escalated to you: ${c.name}`, `${t.customer.name} · "${t.subject}"`, t); toast(`Escalated: ${t.customer.name}`, 'red', 'siren'); }
      else { t.status = 'resolved'; pushFeed('sent', `Email sent to ${t.customer.name} (${t.responseSec}s)`, t.reply.split('\n').filter(Boolean)[1] || '', t); toast(`Email sent to ${t.customer.name}`, '', 'send'); }
      refreshLive(true);
    }, 3800);
  }
  function refreshLive(full) {
    updateBadges();
    const active = document.querySelector('.view.active').id.replace('view-', '');
    if (active === 'live') renderFeed('#liveFeed');
    if (active === 'dashboard') { renderFeed('#miniFeed', 7); if (full) $('#kpis').innerHTML = kpiHTML(stats()); icons(); }
    if (full && ['inbox', 'approvals', 'escalations'].includes(active)) render(active);
  }
  // seed feed from history
  D.tickets.slice(0, 25).reverse().forEach(t => {
    pushFeed('received', `Email received from ${t.customer.name}`, `"${t.subject}"`, t);
    if (t.status === 'resolved') pushFeed('sent', `Email sent to ${t.customer.name} (${t.responseSec}s)`, t.reply.split('\n').filter(Boolean)[1] || '', t);
    if (t.status === 'escalated') pushFeed('escalated', `Escalated to you: ${catOf(t.category).name}`, t.customer.name, t);
    if (t.status === 'pending') pushFeed('draft', 'Draft ready for approval', t.customer.name, t);
  });
  feed.forEach((f, i) => f.time = Date.now() - i * 70000);
  setInterval(() => { if (Math.random() < .8) simulateEmail(); }, 9000);
  setInterval(() => { const a = document.querySelector('.view.active').id; if (a === 'view-live') renderFeed('#liveFeed'); }, 15000);

  // ---------- Inbox ----------
  function renderInbox() {
    const filters = [['all', 'All'], ['open', 'Open'], ['pending', 'Drafts'], ['escalated', 'Escalated'], ['resolved', 'Resolved'], ...D.CATEGORIES.map(c => [c.id, c.name])];
    $('#inboxFilters').innerHTML = filters.map(([k, l]) => `<button class="chip ${inboxFilter === k ? 'active' : ''}" data-k="${k}">${l}</button>`).join('');
    document.querySelectorAll('#inboxFilters .chip').forEach(c => c.onclick = () => { inboxFilter = c.dataset.k; renderInbox(); });
    const list = D.tickets.filter(t => (inboxFilter === 'all' || t.status === inboxFilter || t.category === inboxFilter) &&
      (!search || (t.customer.name + t.subject + t.order + t.customer.email + t.product).toLowerCase().includes(search)));
    $('#ticketList').innerHTML = list.map(t => { const c = catOf(t.category); return `<li class="ticket ${selectedTicket === t.id ? 'active' : ''}" data-id="${t.id}"><div class="ticket-top"><span class="ticket-name">${esc(t.customer.name)}</span><span class="feed-time">${ago(t.time)}</span></div><div class="ticket-subj">${esc(t.subject)}</div><div class="ticket-tags"><span class="tag" style="color:${c.color}"><i data-lucide="${c.icon}"></i>${c.name}</span>${statusTag(t.status)}</div></li>`; }).join('') || '<li class="muted" style="padding:12px">No emails match.</li>';
    document.querySelectorAll('#ticketList .ticket').forEach(el => el.onclick = () => { selectedTicket = el.dataset.id; renderInbox(); });
    const t = D.tickets.find(x => x.id === selectedTicket);
    $('#ticketDetail').innerHTML = t ? ticketDetail(t) : '<div class="empty"><i data-lucide="mail-open"></i><p>Select an email</p></div>';
    if (t) bindTicketActions(t, '#ticketDetail', renderInbox);
    icons();
  }
  function ticketDetail(t) {
    const c = catOf(t.category);
    const prior = D.tickets.filter(x => x.customer.email === t.customer.email).length;
    return `<div class="card-head"><div><h3>${esc(t.subject)}</h3><p class="muted">${t.id} · ${esc(t.customer.email)} · ${ago(t.time)}</p></div><div class="row gap"><span class="tag" style="color:${c.color}"><i data-lucide="${c.icon}"></i>${c.name}</span>${statusTag(t.status)}</div></div>
      <div class="context-box">
        <div class="ctx"><div class="ctx-l"><i data-lucide="shopping-bag"></i>Order</div><div class="ctx-v">#${t.order} · $${t.amount}</div></div>
        <div class="ctx"><div class="ctx-l"><i data-lucide="truck"></i>Tracking</div><div class="ctx-v">In transit · ETA Dec 24</div></div>
        <div class="ctx"><div class="ctx-l"><i data-lucide="crown"></i>VIP</div><div class="ctx-v">${t.category === 'cancel_vip' ? 'Cancelled' : 'Active · $39.99/28d'}</div></div>
        <div class="ctx"><div class="ctx-l"><i data-lucide="package"></i>Product</div><div class="ctx-v">${esc(t.product)}</div></div>
        <div class="ctx"><div class="ctx-l"><i data-lucide="smile"></i>Sentiment</div><div class="ctx-v" style="color:${t.sentiment === 'neutral' ? 'var(--green)' : 'var(--red)'}">${t.sentiment}</div></div>
        <div class="ctx"><div class="ctx-l"><i data-lucide="history"></i>Past emails</div><div class="ctx-v">${prior}</div></div>
      </div>
      <div class="msg"><div class="msg-head"><div class="avatar" style="background:${t.customer.color};width:28px;height:28px;font-size:11px">${initials(t.customer.name)}</div><b>${esc(t.customer.name)}</b><span>${ago(t.time)}</span></div><p>${esc(t.body)}</p></div>
      <div class="steps">
        <div class="step"><i data-lucide="check-circle-2"></i>Categorized as ${c.name} (${(t.confidence * 100).toFixed(0)}% confident)</div>
        <div class="step"><i data-lucide="check-circle-2"></i>Pulled order #${t.order} from Shopify</div>
        <div class="step"><i data-lucide="check-circle-2"></i>Checked tracking in ParcelPanel</div>
        <div class="step"><i data-lucide="check-circle-2"></i>Followed playbook rule: ${c.name}</div>
      </div>
      <div class="msg ai"><div class="msg-head"><div class="avatar" style="background:linear-gradient(135deg,#3b82f6,#a855f7);width:28px;height:28px"><i data-lucide="bot" style="width:14px;height:14px"></i></div><b>AI reply</b><span>${t.status === 'resolved' ? 'Sent in ' + t.responseSec + 's' : 'Draft'}</span></div>
        ${t.status === 'resolved' ? `<p>${esc(t.reply)}</p>` : `<textarea rows="7" class="reply-edit">${esc(t.reply)}</textarea>`}</div>
      ${t.status !== 'resolved' ? `<div class="approval-actions"><button class="btn green" data-act="send"><i data-lucide="send"></i>Approve & send</button><button class="btn ghost" data-act="teach"><i data-lucide="graduation-cap"></i>Send & save as example</button><button class="btn red" data-act="reject"><i data-lucide="x"></i>Reject</button></div>` : ''}`;
  }
  function bindTicketActions(t, root, rerender) {
    const r = $(root);
    r.querySelectorAll('[data-act]').forEach(b => b.onclick = () => {
      const ta = b.closest('.approval, .detail-card')?.querySelector('.reply-edit');
      if (ta) t.reply = ta.value;
      if (b.dataset.act === 'reject') { t.status = 'escalated'; toast('Rejected and moved to escalations', 'red', 'x'); }
      else {
        t.status = 'resolved'; pushFeed('sent', `Email sent to ${t.customer.name} (approved)`, t.reply.split('\n').filter(Boolean)[1] || '', t);
        if (b.dataset.act === 'teach') { const c = catOf(t.category); c.example = t.reply; saveCats(); toast('Sent & saved as a training example', '', 'graduation-cap'); }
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
      <div class="approval-actions"><button class="btn green" data-act="send"><i data-lucide="send"></i>${status === 'escalated' ? 'Send reply' : 'Approve & send'}</button><button class="btn ghost" data-act="teach"><i data-lucide="graduation-cap"></i>Send & teach AI</button>${status === 'pending' ? '<button class="btn red" data-act="reject"><i data-lucide="x"></i>Reject</button>' : ''}</div></div>`; }).join('') || `<div class="empty" style="padding:40px"><i data-lucide="party-popper"></i><p>${emptyMsg}</p></div>`;
    document.querySelectorAll(sel + ' .approval').forEach(card => { const t = D.tickets.find(x => x.id === card.dataset.id);
      card.querySelectorAll('[data-act]').forEach(b => b.onclick = () => { t.reply = card.querySelector('.reply-edit').value;
        if (b.dataset.act === 'reject') { t.status = 'escalated'; toast('Moved to escalations', 'red', 'x'); }
        else { t.status = 'resolved'; pushFeed('sent', `Email sent to ${t.customer.name} (approved)`, t.reply.split('\n').filter(Boolean)[1] || '', t);
          if (b.dataset.act === 'teach') { catOf(t.category).example = t.reply; saveCats(); toast('Sent & AI learned from your edit', '', 'graduation-cap'); } else toast(`Email sent to ${t.customer.name}`, '', 'send'); }
        updateBadges(); cardList(sel, status, emptyMsg); }); });
    icons();
  }
  $('#approveAll').onclick = () => { const p = D.tickets.filter(t => t.status === 'pending'); p.forEach(t => { t.status = 'resolved'; pushFeed('sent', `Email sent to ${t.customer.name} (approved)`, '', t); }); toast(`${p.length} emails sent`, '', 'send'); updateBadges(); render('approvals'); };

  // ---------- Customers ----------
  function renderCustomers() {
    const map = {}; D.tickets.forEach(t => { (map[t.customer.email] ||= { ...t.customer, tickets: [] }).tickets.push(t); });
    const list = Object.values(map).filter(c => !search || (c.name + c.email).toLowerCase().includes(search));
    $('#customerList').innerHTML = list.map(c => `<li class="ticket ${selectedCustomer === c.email ? 'active' : ''}" data-e="${c.email}"><div class="row gap"><div class="avatar" style="background:${c.color}">${initials(c.name)}</div><div style="flex:1;min-width:0"><div class="ticket-name">${esc(c.name)}</div><div class="muted">${esc(c.email)}</div></div><span class="tag">${c.tickets.length} emails</span></div></li>`).join('');
    document.querySelectorAll('#customerList .ticket').forEach(el => el.onclick = () => { selectedCustomer = el.dataset.e; renderCustomers(); });
    const c = map[selectedCustomer];
    $('#customerDetail').innerHTML = c ? `<div class="row gap" style="margin-bottom:16px"><div class="avatar" style="background:${c.color};width:56px;height:56px;font-size:18px">${initials(c.name)}</div><div><h3>${esc(c.name)}</h3><p class="muted">${esc(c.email)}</p></div></div>
      <div class="context-box"><div class="ctx"><div class="ctx-l"><i data-lucide="mail"></i>Emails</div><div class="ctx-v">${c.tickets.length}</div></div><div class="ctx"><div class="ctx-l"><i data-lucide="shopping-bag"></i>Orders</div><div class="ctx-v">${new Set(c.tickets.map(t => t.order)).size}</div></div><div class="ctx"><div class="ctx-l"><i data-lucide="dollar-sign"></i>Lifetime value</div><div class="ctx-v">$${c.tickets.reduce((a, t) => a + +t.amount, 0).toFixed(2)}</div></div></div>
      <h3 style="margin:8px 0 10px">Timeline</h3>${c.tickets.map(t => `<div class="msg"><div class="msg-head"><b>${esc(t.subject)}</b><span>${ago(t.time)}</span>${statusTag(t.status)}</div><p class="muted">${esc(t.body)}</p></div>`).join('')}` : '<div class="empty"><i data-lucide="user"></i><p>Select a customer</p></div>';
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
  function saveCats() { store.set('categories', D.CATEGORIES.map(({ id, name, icon, color, mode, rule, example }) => ({ id, name, icon, color, mode, rule, example }))); }
  function renderPlaybook() {
    $('#playbookList').innerHTML = D.CATEGORIES.map(c => `<div class="rule" data-id="${c.id}">
      <div><div class="rule-name"><span class="auto-icon" style="color:${c.color}"><i data-lucide="${c.icon}"></i></span><input type="text" class="f-name" value="${esc(c.name)}"></div>
        <p class="muted" style="margin-top:10px">${D.tickets.filter(t => t.category === c.id).length} emails this week</p></div>
      <div><label>Rule</label><textarea rows="5" class="f-rule">${esc(c.rule)}</textarea></div>
      <div><label>Example reply</label><textarea rows="5" class="f-ex">${esc(c.example)}</textarea></div></div>`).join('');
    document.querySelectorAll('.rule').forEach(r => r.querySelectorAll('input,textarea').forEach(i => i.onchange = () => {
      const c = catOf(r.dataset.id); c.name = r.querySelector('.f-name').value; c.rule = r.querySelector('.f-rule').value; c.example = r.querySelector('.f-ex').value; saveCats(); toast('Playbook saved', '', 'save');
    }));
    icons();
  }
  $('#addRule').onclick = () => { const n = prompt('Category name (e.g. "Wholesale inquiry")'); if (!n) return; D.CATEGORIES.push({ id: 'c' + Date.now(), name: n, icon: 'tag', color: '#8b5cf6', mode: 'draft', rule: '', example: 'Hi {first_name},\n\n\n\nPresela Support' }); saveCats(); renderPlaybook(); };

  // ---------- Automations ----------
  function renderAutomations() {
    $('#autoList').innerHTML = D.CATEGORIES.map(c => `<div class="auto-row"><div class="auto-icon" style="color:${c.color}"><i data-lucide="${c.icon}"></i></div><div class="auto-meta"><b>${esc(c.name)}</b><p class="muted">${c.mode === 'auto' ? 'AI replies on its own' : c.mode === 'draft' ? 'AI drafts, you approve' : 'Always goes to you'}</p></div>
      <div class="seg" data-id="${c.id}">${['auto', 'draft', 'human'].map(m => `<button data-m="${m}" class="${c.mode === m ? 'active' : ''}">${{ auto: 'Auto-send', draft: 'Draft', human: 'Human' }[m]}</button>`).join('')}</div></div>`).join('');
    document.querySelectorAll('.seg').forEach(s => s.querySelectorAll('button').forEach(b => b.onclick = () => { const c = catOf(s.dataset.id); c.mode = b.dataset.m; saveCats(); renderAutomations(); toast(`${c.name} → ${b.textContent}`, '', 'workflow'); }));
    icons();
  }

  // ---------- Integrations ----------
  function renderIntegrations() {
    const ints = [
      ['Atomic Mail', 'support@presela.com via JMAP / MCP. Reads and sends every email.', 'mail', '#3b82f6', 'Next'],
      ['AI model', 'Claude / Grok API. Categorizes, drafts and writes replies.', 'brain', '#a855f7', 'Next'],
      ['Shopify', 'Order lookups, refunds, address changes, cancels.', 'shopping-bag', '#22c55e', 'Next'],
      ['ParcelPanel', 'Live tracking status and ETAs.', 'truck', '#06b6d4', 'Next'],
      ['Reign CRM', 'VIP membership lookups and instant cancels.', 'crown', '#f59e0b', 'Next'],
      ['Supabase', 'Database + realtime live feed.', 'database', '#22c55e', 'Next'],
      ['Phone alerts', 'Push / SMS when something is escalated.', 'bell-ring', '#ef4444', 'Later'],
      ['Chargeback alerts', 'Ethoca / Verifi alerts once BIN & CAID arrive.', 'shield-alert', '#ef4444', 'Later'],
      ['Facebook & Instagram DMs', 'Answer comments and DMs with the same playbook.', 'message-circle', '#3b82f6', 'Later'],
    ];
    $('#intGrid').innerHTML = ints.map(([n, d, i, c, s]) => `<div class="int"><div class="int-top"><div class="int-logo" style="background:color-mix(in srgb, ${c} 18%, transparent);color:${c}"><i data-lucide="${i}"></i></div><div style="flex:1"><b>${n}</b></div><span class="tag ${s === 'Next' ? 'amber' : ''}">${s === 'Next' ? 'Phase 1' : 'Phase 2'}</span></div><p class="muted">${d}</p><button class="btn ghost sm" onclick="alert('Add the API key in .env, see README')"><i data-lucide="plug"></i>Connect</button></div>`).join('');
    icons();
  }

  // ---------- Settings ----------
  function renderSettings() {
    const f = [['refundLimit', 'Auto-refund limit ($)', 'AI can refund up to this amount without asking you.', 'number'], ['repSalary', 'Rep salary you\'re saving ($/mo)', 'Used for the money-saved card.', 'number'],
      ['minutesPerEmail', 'Minutes a human takes per email', 'Used for hours-saved.', 'number'], ['escalatePhone', 'Escalation phone number', 'Gets a text for chargebacks and angry customers.', 'text'],
      ['signature', 'Email signature', 'Added to every reply.', 'text'], ['tone', 'Reply tone', 'How the AI should sound.', 'select']];
    $('#settingsForm').innerHTML = f.map(([k, l, p, type]) => `<div class="setting"><label>${l}</label><p>${p}</p>${type === 'select' ? `<select data-k="${k}">${['Friendly & short', 'Professional', 'Warm & detailed'].map(o => `<option ${settings[k] === o ? 'selected' : ''}>${o}</option>`).join('')}</select>` : `<input type="${type}" data-k="${k}" value="${esc(settings[k])}">`}</div>`).join('');
    document.querySelectorAll('#settingsForm [data-k]').forEach(i => i.onchange = () => { settings[i.dataset.k] = i.type === 'number' ? +i.value : i.value; store.set('settings', settings); toast('Settings saved', '', 'save'); });
  }

  function render(view) {
    ({ dashboard: renderDashboard, live: () => renderFeed('#liveFeed'), inbox: renderInbox, approvals: () => cardList('#approvalList', 'pending', 'All caught up. No drafts waiting.'),
      escalations: () => cardList('#escList', 'escalated', 'Nothing needs you right now.'), customers: renderCustomers, analytics: renderAnalytics, playbook: renderPlaybook,
      automations: renderAutomations, integrations: renderIntegrations, settings: renderSettings }[view] || (() => {}))();
    updateBadges(); icons();
  }

  render('dashboard');
})();
