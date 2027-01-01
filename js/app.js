// The dashboard screens. One piece of code for the real app and the demo: only the backend (B) differs.
// Rule for this whole file: anything that came from an email, a customer or the database goes through esc() before it is shown.
(() => {
  const { esc, color, icon, $, $$, icons, ago, fmtDate, fmtFull, initials, usd, pct, toast, modal, formModal, copy, ls } = window.U;
  const demo = !!sessionStorage.getItem('psa_demo') || !window.LiveBackend.enabled;
  const B = demo ? window.DemoBackend : window.LiveBackend;
  const S = { stores: [], store: null, role: 'agent', me: null, data: null, tickets: [], more: false, cats: [], feed: [], status: null, view: 'needs', sel: null, selCustomer: null, found: null, focus: 0 };
  window.App = { S, B };

  const catOf = (id) => S.cats.find((c) => c.id === id) || S.cats[0] || { id: '', name: 'Other', icon: 'tag', color: '#3b82f6', mode: 'draft' };
  const owner = () => S.role === 'owner';
  const fail = (e) => toast(e?.message || String(e), 'red', 'alert-triangle');
  const STATUS = { resolved: ['green', 'check', 'Done'], pending: ['amber', 'clock', 'Draft waiting'], escalated: ['red', 'siren', 'Needs you'], open: ['blue', 'loader', 'Working on it'], skipped: ['', 'ban', 'Skipped'] };
  const statusTag = (t) => { const s = STATUS[t.status]; if (!s) return ''; const label = t.status === 'resolved' ? ({ ai_auto: 'Sent by AI', ai_approved: 'Approved draft', you_edited: 'Edited by you', you_wrote: 'Written by you', skipped: 'Skipped by you' }[t.resolution] || 'Done') : s[2]; return `<span class="tag ${s[0]}"><i data-lucide="${s[1]}"></i>${label}</span>`; };
  const catTag = (t) => { const c = catOf(t.category); return `<span class="tag" style="color:${color(c.color)}"><i data-lucide="${icon(c.icon)}"></i>${esc(c.name)}</span>`; };
  const lastIn = (t) => [...t.thread].reverse().find((m) => m.from === 'customer');
  // Who is waiting on whom: the customer wrote last and nobody closed it = they need a reply
  const replyState = (t) => { if (t.status === 'skipped' || t.resolution === 'skipped') return 'skipped'; const last = t.thread[t.thread.length - 1]; return last?.from === 'us' ? 'replied' : 'needs'; };
  const replyTag = (t) => ({ needs: '<span class="tag amber"><i data-lucide="reply"></i>Needs reply</span>', replied: '<span class="tag green"><i data-lucide="check"></i>Replied</span>', skipped: `<span class="tag">${esc(t.skipReason || 'Skipped')}</span>` }[replyState(t)]);
  const isBlocked = (t) => (t.flags || []).some((f) => f.level === 'block');
  const flagList = (flags) => (flags || []).length ? `<ul class="flags">${flags.map((f) => `<li class="${f.level === 'block' ? 'block' : 'warn'}"><i data-lucide="${f.level === 'block' ? 'octagon-alert' : 'triangle-alert'}"></i><span>${esc(f.text)}</span></li>`).join('')}</ul>` : '';

  // ---------------- Navigation ----------------
  const TITLES = {
    needs: ['Needs You', 'Urgent first, then drafts, then to-dos and anything stuck.'], paste: ['Paste an Email', 'Works with any inbox, without connecting it.'], inbox: ['Inbox', 'Every thread, with the order and membership beside it.'],
    live: ['Live Feed', 'Watch it work.'], customers: ['Customers', 'Full history per customer.'], dashboard: ['Dashboard', 'Today at a glance.'], analytics: ['Analytics', 'Real numbers only.'],
    checklist: ['Setup checklist', 'What is connected and what is left.'], connect: ['Connect', 'Inbox, Shopify, Reign and AI.'], playbook: ['Playbook', 'The rules the AI follows.'], automations: ['Auto-send', 'What may send on its own.'],
    health: ['Health', 'Is everything running?'], settings: ['Settings', 'Limits, people and alerts.'],
  };
  // which screen and email were open, for this tab only, so a refresh lands on the same place
  const remember = (k, v) => { try { sessionStorage.setItem(k, v); } catch { /* not kept */ } };
  const recall = (k) => { try { return sessionStorage.getItem(k) || ''; } catch { return ''; } };
  function go(view) {
    if (!TITLES[view]) view = 'needs';
    S.view = view; remember('psa_view', view);
    $$('.nav-item').forEach((n) => n.classList.toggle('active', n.dataset.view === view));
    $$('.view').forEach((v) => v.classList.toggle('active', v.id === 'view-' + view));
    $('#viewTitle').textContent = TITLES[view][0]; $('#viewSub').textContent = TITLES[view][1];
    $('#sidebar').classList.remove('open'); $('#newPill')?.remove(); S.detailSig = '';
    render();
  }
  $$('.nav-item').forEach((n) => n.addEventListener('click', () => go(n.dataset.view)));
  document.addEventListener('click', (e) => { const g = e.target.closest('[data-goto]'); if (g) go(g.dataset.goto); const c = e.target.closest('[data-copy]'); if (c) { e.stopPropagation(); copy(c.dataset.copy, c.dataset.label || 'text'); } });
  $('#menuBtn').onclick = () => $('#sidebar').classList.toggle('open');
  let searchTimer = null;
  $('#globalSearch').oninput = (e) => { inboxF.q = e.target.value; inboxF.page = 1; if (S.view !== 'inbox') go('inbox'); else renderInbox(); clearTimeout(searchTimer); searchTimer = setTimeout(deepSearch, 400); };
  async function deepSearch() { const q = inboxF.q.trim(); if (q.length < 3) { S.found = null; return; } try { S.found = await B.search(S.store.id, q); if (S.view === 'inbox') renderInbox(); } catch { /* local filter still works */ } }

  function setPausedUI(p) {
    $('#pauseBtn').innerHTML = p ? '<i data-lucide="play"></i><span>Resume AI</span>' : '<i data-lucide="pause"></i><span>Pause AI</span>';
    $('.ai-status').classList.toggle('paused', p); $('.ai-status b').textContent = p ? 'AI Paused' : 'AI Online'; icons();
  }
  $('#pauseBtn').onclick = async () => {
    const p = !S.store.paused;
    if (p && !(await modal({ title: 'Pause the AI?', body: 'Nothing will be drafted or sent while paused. Every new email is still saved, and Resume drafts everything that waited.', icon: 'pause', tone: 'amber', confirm: 'Pause everything' }))) return;
    try { const r = await B.admin({ action: 'set_paused', store_id: S.store.id, paused: p }); S.store.paused = p; setPausedUI(p); toast(p ? 'Paused. New emails are being saved.' : `Resumed.${r.caught_up?.done ? ` ${r.caught_up.done} waiting email(s) drafted.` : ''}`, p ? 'red' : '', p ? 'pause' : 'play'); if (!p) reload(); } catch (e) { fail(e); }
  };

  // ---------------- Loading ----------------
  let loadSeq = 0;
  async function loadStore() {
    const my = ++loadSeq; const st = S.store;
    S.sel = null; S.selCustomer = null; S.found = null; S.status = null; inboxF.page = 1;
    if (!st) { $('#aiStatusSub').textContent = 'No store yet'; return render(); }
    S.role = (S.me?.stores || []).find((x) => x.store_id === st.id)?.role || 'agent';
    $('#aiStatusSub').textContent = 'Loading ' + st.name + '…';
    try {
      const d = await B.load(st.id); if (my !== loadSeq) return;
      S.data = d; S.tickets = d.tickets; S.more = d.more; S.oldest = d.oldest; S.cats = d.playbook; S.feed = d.events.slice();
      setPausedUI(!!st.paused);
      B.subscribe(st.id, onEvent);
      $('#aiStatusSub').textContent = (demo ? 'Demo · ' : 'Live · ') + st.name;
    } catch (e) { console.error(e); $('#aiStatusSub').textContent = 'Could not load'; fail(e); S.data = null; S.tickets = []; }
    render();
  }
  async function reload(quiet) { if (!S.store) return; try { const d = await B.load(S.store.id); const got = new Set(d.tickets.map((x) => x.id)), keep = S.tickets.filter((t) => !got.has(t.id) && t.updated < new Date(d.oldest || 0) && ['resolved', 'skipped'].includes(t.status)); S.data = d; S.tickets = [...d.tickets, ...keep]; S.cats = d.playbook; S.feed = d.events.slice(); if (!quiet) render(); else updateBadges(); } catch (e) { if (!quiet) fail(e); } }
  async function refreshTicket(id) { const t = await B.ticket(id); if (!t) return; const i = S.tickets.findIndex((x) => x.id === id); if (i >= 0) S.tickets[i] = t; else S.tickets.unshift(t); return t; }
  let eventTimer = null;
  async function onEvent(e) {
    if (e.store_id && e.store_id !== S.store?.id) return;
    S.feed.unshift(e); if (S.feed.length > 200) S.feed.pop();
    if (e.type === 'escalated') toast(e.title, 'red', 'siren');
    if (e.ticket_id) await refreshTicket(e.ticket_id).catch(() => {});
    if (S.view === 'live') renderFeed('#liveFeed'); if (S.view === 'dashboard') renderFeed('#miniFeed', 7);
    updateBadges();
    if (e.type === 'received') toast(e.title, '', 'mail');
    clearTimeout(eventTimer); eventTimer = setTimeout(() => reload(true).then(autoShow), 1200);
  }
  // New mail shows up by itself. The screen is only redrawn when something changed, and what you typed is kept.
  const listSig = () => JSON.stringify([S.tickets.map((t) => [t.id, t.status, +t.updated, t.thread.length, t.draft]), (S.data?.todos || []).map((a) => a.id + a.status), (S.data?.unsure || []).length, (S.data?.jobs || []).map((j) => j.id + j.status)]);
  const threadSig = (t) => (t ? JSON.stringify([t.id, t.status, t.thread.length, t.draft, t.flags, t.order, t.escalateReason]) : '');
  let showTimer = null;
  function autoShow() {
    clearTimeout(showTimer);
    const draw = { needs: renderNeeds, inbox: () => renderInbox(true), customers: renderCustomers, dashboard: renderDashboard }[S.view];
    updateBadges();
    if (!draw || !S.data || listSig() === S.shown) return;
    if ($('.modal-overlay') || $('.armed')) { showTimer = setTimeout(autoShow, 2000); return; }      // never pull a button or a box out from under a tap
    keepTyping(draw); S.shown = listSig(); icons();
  }
  function keepTyping(draw) {
    const view = $('#view-' + S.view), key = (el) => (el.closest('.approval')?.dataset.id || S.sel || '') + ':' + (el.className || '') + ':' + el.id;
    const kept = $$('textarea', view).filter((el) => el.value !== el.defaultValue || el === document.activeElement).map((el) => ({ k: key(el), value: el.value, edited: el.value !== el.defaultValue, focus: el === document.activeElement, from: el.selectionStart, to: el.selectionEnd }));
    const y = window.scrollY, actions = !!$('#actionsPanel h3', view), sel = S.sel;
    draw();
    for (const x of kept) { const el = $$('textarea', view).find((n) => key(n) === x.k); if (!el) continue; if (x.edited) el.value = x.value; if (x.focus) { el.focus({ preventScroll: true }); el.setSelectionRange(x.from, x.to); } }
    if (actions && S.sel === sel && $('#loadActions', view)) $('#loadActions', view).click();
    window.scrollTo(0, y);
  }
  function needsCounts() {
    const d = S.data || {}; const urgent = S.tickets.filter((t) => t.status === 'escalated'), drafts = S.tickets.filter((t) => t.status === 'pending');
    const todos = (d.todos || []).length + (d.unsure || []).length, stuck = (d.jobs || []).filter((j) => j.status === 'stuck').length;
    return { urgent, drafts, todos, stuck, total: urgent.length + drafts.length + todos + stuck };
  }
  function updateBadges() {
    const st = S.data?.stats, money = (v) => '$' + Number(v || 0).toFixed(2), limit = Number(S.store?.ai_monthly_limit_usd || 0);
    $('#aiCost').hidden = !st; if (st) $('#aiCost').innerHTML = `AI today: <b>${money(st.ai_cost_today)}</b><br>This month: <b>${money(st.ai_cost_month)}</b>${limit ? ' of ' + money(limit) : ''}`;
    const n = needsCounts(); $('#navNeeds').textContent = n.total; $('#navNeeds').className = 'badge ' + (n.urgent.length ? 'danger' : n.total ? 'warn' : '');
    const h = S.data?.health; const bad = h ? h.mail_errors + h.stuck_jobs + h.unsure_sends + h.unsure_actions : 0; $('#navHealth').hidden = !bad; $('#navHealth').textContent = bad;
  }

  // ---------------- Sending, skipping ----------------
  // a newer email came in since this was on the screen: show it, so the next try answers the right one
  async function newer(e, t) { if (e.info?.newer) { await refreshTicket(t.id).catch(() => {}); render(); } throw e; }
  // Copying is how a pasted email gets answered, so the reply is checked first, exactly like before a send.
  async function copyReply(t, text) {
    if (t.source !== 'paste') return copy(text, 'the reply');
    try {
      const r = await B.act({ type: 'check_reply', ticket_id: t.id, body: text });
      if (r.blocked) return modal({ title: 'Not copied yet', body: (r.flags.find((f) => f.level === 'block') || {}).text || 'This reply says something that did not happen.', icon: 'octagon-alert', tone: 'red', confirm: 'OK', cancel: '' });
      if (!(await copy(text, 'the reply')) && (await modal({ title: 'Checked. Copy it now?', icon: 'copy', confirm: 'Copy reply' }))) copy(text, 'the reply');
    } catch (e) { fail(e); }
  }
  async function sendTicket(t, text, opts = {}) {
    let r;
    try { r = await B.act({ type: t.source === 'paste' ? 'mark_sent' : 'send_reply', ticket_id: t.id, body: text, teach: !!opts.teach, no_action: !!opts.noAction, for_message: t.lastInId || undefined }); }
    catch (e) {
      if (!e.info?.action_first) return newer(e, t);
      if (!(await modal({ title: 'Nothing was refunded or cancelled yet', body: 'This customer asked for a refund or a cancel. Go back and do that first. Only send now if this reply needs no refund or cancel, like a question or a no.', icon: 'hand', tone: 'amber', confirm: 'No action needed, send it', cancel: 'Go back' }))) return;
      return sendTicket(t, text, { ...opts, noAction: true });
    }
    await refreshTicket(t.id); if (demo) await reload(true);
    toast(r.already ? 'That reply was already sent. Nothing was sent twice.' : t.source === 'paste' ? 'Marked as sent' : `Email sent to ${t.customer.first}`, '', 'send'); updateBadges();
  }
  async function sendMore(t, text, after) {
    const r = await B.act({ type: 'send_reply', ticket_id: t.id, body: text, after, for_message: t.lastInId || undefined }).catch((e) => newer(e, t));
    moreDrafts.delete(t.id); await refreshTicket(t.id); if (demo) await reload(true);
    toast(r.already ? 'That message was already sent. Nothing was sent twice.' : `Email sent to ${t.customer.first}`, '', 'send'); updateBadges();
  }
  async function skipTicket(t) {
    if (!(await modal({ title: 'Skip this email?', body: 'No reply will be sent. It is counted as skipped, not as answered.', icon: 'x-circle', tone: 'red', confirm: 'Skip email' }))) return false;
    await B.act({ type: 'skip', ticket_id: t.id, for_message: t.lastInId || undefined }).catch((e) => newer(e, t)); await refreshTicket(t.id); if (demo) await reload(true); toast('Skipped. No email was sent.', '', 'ban'); updateBadges(); return true;
  }
  // Tell the AI what to do, in plain words. It writes the reply again, and remembers it if you want.
  async function coach(t) {
    const name = catOf(t.category).name;
    const v = await formModal({ title: 'Tell the AI what to do', icon: 'message-square-plus', confirm: 'Write it again', intro: 'Say it like you would to a new helper. The reply is written again. Nothing is sent.',
      fields: [{ key: 'instruction', label: 'What should it do?', plain: 'What it should do', type: 'textarea', rows: 4, required: true, placeholder: 'e.g. Be warmer, and say their VIP is cancelled but the order already shipped.' },
        { key: 'remember', label: 'Use this for', type: 'select', value: owner() ? 'type' : 'no', options: owner() ? [['type', `Every "${name}" email from now on`], ['all', 'Every email from now on'], ['no', 'Just this email']] : [['no', 'Just this email']] }] });
    if (!v) return false;
    toast('Writing it again…', '', 'loader');
    const r = await B.act({ type: 'redraft', ticket_id: t.id, instruction: v.instruction, remember: v.remember });
    await refreshTicket(t.id); await reload(true);
    if (r.drafted === false) toast(r.note || 'No draft could be written.', 'red', 'alert-triangle'); else toast(r.lesson ? 'Written again, and remembered' : 'Written again', '', 'sparkles');
    return true;
  }
  async function redraft(id) { const r = await B.act({ type: 'redraft', ticket_id: id }); if (r.drafted === false) toast(r.note || 'No draft could be written.', 'red', 'alert-triangle'); else toast('New draft written', '', 'sparkles'); return r; }
  // two taps to approve: the first tap arms the button, the second one sends
  function armThenSend(btn, fn) {
    if (btn.dataset.armed) { clearTimeout(+btn.dataset.armed); delete btn.dataset.armed; btn.disabled = true; return fn().catch(fail).finally(() => { btn.disabled = false; }); }
    const old = btn.innerHTML; btn.innerHTML = '<i data-lucide="send"></i>Tap again to send'; btn.classList.add('armed'); icons();
    btn.dataset.armed = setTimeout(() => { delete btn.dataset.armed; btn.innerHTML = old; btn.classList.remove('armed'); icons(); }, 4000);
  }

  // ---------------- Needs You ----------------
  function draftCard(t) {
    const m = lastIn(t), blockedNow = isBlocked(t), paste = t.source === 'paste';
    return `<div class="approval ${t.status === 'escalated' ? 'urgent' : ''}" data-id="${esc(t.id)}" tabindex="-1">
      <div class="approval-head"><div class="avatar" style="background:${color(t.customer.color)}">${esc(initials(t.customer.name))}</div>
        <div style="flex:1;min-width:0"><b>${esc(t.customer.name)}</b> <span class="muted">· ${esc(t.subject)}</span>
          <div class="ticket-tags">${catTag(t)}${t.order ? `<span class="tag green"><i data-lucide="badge-check"></i>#${esc(t.order)}</span>` : '<span class="tag"><i data-lucide="search-x"></i>No order matched</span>'}${paste ? '<span class="tag blue"><i data-lucide="clipboard-paste"></i>Pasted</span>' : ''}<span class="tag">${ago(t.updated)}</span></div></div></div>
      ${t.escalateReason ? `<div class="why"><i data-lucide="siren"></i>${esc(t.escalateReason)}</div>` : ''}
      <div class="msg" style="margin-bottom:8px"><p class="clamp">${esc(m ? m.text : '')}</p></div>
      ${flagList(t.flags)}
      ${t.draft ? `<textarea rows="5" class="reply-edit" aria-label="Reply">${esc(t.draft)}</textarea>` : '<p class="muted">No draft was written for this one. Open the thread to answer it yourself.</p>'}
      <div class="approval-actions">
        ${t.draft && !blockedNow ? (paste ? `<button class="btn green" data-do="copy"><i data-lucide="copy"></i>Copy reply</button><button class="btn ghost" data-do="send"><i data-lucide="check"></i>I sent it</button>` : `<button class="btn green" data-do="send"><i data-lucide="send"></i>Approve &amp; send</button>`) : ''}
        ${blockedNow ? `<button class="btn amber" data-do="open"><i data-lucide="hand"></i>Open to do the action first</button>` : `<button class="btn ghost" data-do="open"><i data-lucide="maximize-2"></i>Open thread</button>`}
        <button class="btn ghost" data-do="coach"><i data-lucide="message-square-plus"></i>Tell the AI</button>
        <button class="btn red" data-do="skip"><i data-lucide="x"></i>Skip</button></div></div>`;
  }
  const TODO_LABEL = { refund: 'Refund', cancel_vip: 'Cancel membership', replacement: 'Send replacement', update_address: 'Change address', refund_last_charge: 'Refund last charge', cancel_order: 'Cancel the order in Shopify', other: 'Manual step' };
  function todoRow(a) {
    const t = S.tickets.find((x) => x.id === a.ticket_id), unsure = a.status === 'unknown';
    return `<div class="todo ${unsure ? 'unsure' : ''}" data-action="${esc(a.id)}"><div class="todo-ic"><i data-lucide="${unsure ? 'circle-help' : 'square'}"></i></div>
      <div style="flex:1;min-width:0"><b>${unsure ? 'Not sure it went through: ' : 'To do: '}${esc(TODO_LABEL[a.type] || a.type)}${a.amount_cents ? ' · ' + usd(a.amount_cents) : ''}</b><p class="muted">${esc(t ? t.customer.name + ' · ' : '')}${esc(a.note || '')}</p></div>
      <div class="row gap">${unsure ? `<button class="btn amber sm" data-act="check"><i data-lucide="search-check"></i>Check</button>` : `<button class="btn green sm" data-act="tick"><i data-lucide="check"></i>Tick off</button>`}${t ? `<button class="btn ghost sm" data-open="${esc(t.id)}">Open</button>` : ''}</div></div>`;
  }
  function unsureSendRow(o) {
    return `<div class="todo unsure" data-outbox="${esc(o.id)}"><div class="todo-ic"><i data-lucide="circle-help"></i></div><div style="flex:1;min-width:0"><b>Not sure this reply went out</b><p class="muted">To ${esc(o.to_email)} · ${esc(o.subject)}. Look in the Sent folder of the inbox, then pick one.</p></div>
      <div class="row gap"><button class="btn green sm" data-ob="sent">It was sent</button><button class="btn amber sm" data-ob="resend">Send again</button><button class="btn ghost sm" data-open="${esc(o.ticket_id)}">Open</button></div></div>`;
  }
  function renderNeeds() {
    const n = needsCounts(), d = S.data || {}, el = $('#needsList');
    const stuckJobs = (d.jobs || []).filter((j) => j.status === 'stuck'), waiting = (d.jobs || []).filter((j) => j.status === 'waiting');
    const reasons = { paused: 'the AI is paused', no_ai_key: 'no AI key is set', ai_limit: 'the monthly AI limit was reached' };
    const waitWhy = [...new Set(waiting.map((j) => reasons[j.wait_reason] || 'they are waiting'))].join(', ');
    $('#needsSummary').textContent = n.total ? `${n.urgent.length} urgent · ${n.drafts.length} draft${n.drafts.length === 1 ? '' : 's'} · ${n.todos} to-do${n.todos === 1 ? '' : 's'}${n.stuck ? ` · ${n.stuck} stuck` : ''}` : '';
    $('#approveAll').hidden = !n.drafts.length;
    const sec = (title, ic, html) => (html ? `<h3 class="sec"><i data-lucide="${ic}"></i>${title}</h3>${html}` : '');
    const working = S.tickets.filter((t) => t.status === 'open' && Date.now() - t.updated > 10 * 60000 && !waiting.some((j) => j.ticket_id === t.id) && !stuckJobs.some((j) => j.ticket_id === t.id));
    const learned = d.learned ?? 0, spots = (d.spots || []).filter((c) => !c.verdict && S.tickets.some((t) => t.id === c.ticket_id)).length;
    el.innerHTML = [
      learned < 50 && (S.tickets.length || demo) ? `<div class="action-box learn"><i data-lucide="graduation-cap"></i><div style="flex:1"><b>The AI has learned from ${learned} of your replies.</b> It counts the ones you send here and from your mail app. Aim for 50. Nothing sends on its own.<div class="meter"><span style="width:${Math.min(100, learned * 2)}%"></span></div></div></div>` : '',
      spots && owner() ? `<div class="action-box"><i data-lucide="search-check"></i><div style="flex:1"><b>Weekly check:</b> look at ${spots} sent repl${spots === 1 ? 'y' : 'ies'} to make sure they are still good.</div><button class="btn sm" data-goto="automations">Check</button></div>` : '',
      waiting.length ? `<div class="action-box"><i data-lucide="hourglass"></i><div style="flex:1"><b>${waiting.length} email${waiting.length === 1 ? ' is' : 's are'} saved and waiting</b> because ${esc(waitWhy)}. Nothing is lost.</div><button class="btn ghost sm" data-goto="${waiting.some((j) => j.wait_reason === 'no_ai_key') ? 'connect' : 'settings'}">Fix it</button></div>` : '',
      sec('Urgent', 'siren', n.urgent.map(draftCard).join('')),
      sec('Drafts to approve', 'file-pen-line', n.drafts.map(draftCard).join('')),
      sec('To-dos', 'list-todo', (d.unsure || []).map(unsureSendRow).join('') + (d.todos || []).map(todoRow).join('')),
      sec('Stuck', 'alert-triangle', (stuckJobs.length > 1 ? `<button class="btn amber sm" data-retryall="1" style="margin-bottom:8px"><i data-lucide="refresh-cw"></i>Try all ${stuckJobs.length} again</button>` : '') + stuckJobs.map((j) => { const t = S.tickets.find((x) => x.id === j.ticket_id); return `<div class="todo unsure"><div class="todo-ic"><i data-lucide="alert-triangle"></i></div><div style="flex:1;min-width:0"><b>${esc(t ? t.customer.name + ' · ' + t.subject : 'An email')}</b><p class="muted">The draft could not be written after ${j.attempts} tries. ${esc(j.last_error || '')}</p></div><div class="row gap"><button class="btn amber sm" data-redraft="${esc(j.ticket_id)}">Try again</button><button class="btn ghost sm" data-open="${esc(j.ticket_id)}">Open</button></div></div>`; }).join('')
        + working.map((t) => `<div class="todo"><div class="todo-ic"><i data-lucide="loader"></i></div><div style="flex:1;min-width:0"><b>${esc(t.customer.name)} · ${esc(t.subject)}</b><p class="muted">Saved ${ago(t.updated)}, still being worked on.</p></div><button class="btn ghost sm" data-open="${esc(t.id)}">Open</button></div>`).join('')),
    ].join('') || `<div class="empty" style="padding:50px"><i data-lucide="party-popper"></i><p><b>All caught up.</b></p><p class="muted">${S.tickets.length ? 'Nothing needs you right now. New emails will show up here on their own.' : (S.status?.connections?.length || demo ? 'No emails yet. When a customer writes, their email and a draft reply appear here.' : 'No emails yet. Connect an inbox, or use Paste an Email to try it now.')}</p>${!S.tickets.length && !demo ? '<div class="row gap" style="justify-content:center;margin-top:12px"><button class="btn" data-goto="checklist">Open the setup checklist</button><button class="btn ghost" data-goto="paste">Paste an email</button></div>' : ''}</div>`;
    S.focus = Math.min(S.focus, Math.max(0, $$('#needsList .approval').length - 1)); markFocus(false); icons();
  }
  const cards = () => $$('#needsList .approval');
  function markFocus(scroll = true) { cards().forEach((c, i) => c.classList.toggle('focus', i === S.focus)); if (scroll) cards()[S.focus]?.scrollIntoView({ block: 'center', behavior: 'smooth' }); }
  $('#needsList').addEventListener('click', async (e) => {
    const open = e.target.closest('[data-open]'); if (open) { S.sel = open.dataset.open; inboxF.status = 'all'; return go('inbox'); }
    const rd = e.target.closest('[data-redraft]'); if (rd) { rd.disabled = true; return redraft(rd.dataset.redraft).then(() => reload()).catch(fail); }
    const all = e.target.closest('[data-retryall]'); if (all) { all.disabled = true; return B.admin({ action: 'retry_stuck', store_id: S.store.id }).then((r) => { toast(`${r.retried} email${r.retried === 1 ? '' : 's'} back in line, ${r.jobs?.done ?? 0} drafted so far.`, '', 'refresh-cw'); return reload(); }).catch(fail); }
    const ab = e.target.closest('[data-act]'); if (ab) { const id = ab.closest('[data-action]').dataset.action; ab.disabled = true; return Promise.resolve(ab.dataset.act !== 'retry' || okRetry()).then((yes) => yes && B.act({ type: ab.dataset.act, action_id: id }).then((r) => { toast(r.message || (r.status === 'done_manual' ? 'Ticked off' : 'Checked'), r.ok === false ? 'red' : '', 'check'); return reload(); })).catch(fail).finally(() => (ab.disabled = false)); }
    const ob = e.target.closest('[data-ob]'); if (ob) { const id = ob.closest('[data-outbox]').dataset.outbox; ob.disabled = true; return B.act({ type: 'outbox_resolve', outbox_id: id, choice: ob.dataset.ob }).then(() => { toast(ob.dataset.ob === 'sent' ? 'Recorded as sent' : 'Sent again', '', 'send'); return reload(); }).catch(fail); }
    const b = e.target.closest('[data-do]'); if (!b) { const c = e.target.closest('.approval'); if (c) { S.focus = cards().indexOf(c); markFocus(false); } return; }
    const card = b.closest('.approval'), t = S.tickets.find((x) => x.id === card.dataset.id); if (!t) return;
    const text = $('.reply-edit', card)?.value ?? t.draft;
    if (b.dataset.do === 'open') { S.sel = t.id; inboxF.status = 'all'; return go('inbox'); }
    if (b.dataset.do === 'coach') { b.disabled = true; return coach(t).then((ok) => ok && renderNeeds()).catch(fail).finally(() => (b.disabled = false)); }
    if (b.dataset.do === 'copy') return copyReply(t, text);
    if (b.dataset.do === 'skip') return skipTicket(t).then((ok) => ok && renderNeeds()).catch(fail);
    if (b.dataset.do === 'send') armThenSend(b, () => sendTicket(t, text).then(renderNeeds));
  });
  $('#approveAll').onclick = async () => {
    const drafts = S.tickets.filter((t) => t.status === 'pending' && t.draft && t.source !== 'paste'), clean = drafts.filter((t) => !(t.flags || []).length);
    if (!clean.length) return toast('No clean drafts to send. The ones left each need a look.', '', 'info');
    if (!(await modal({ title: `Send ${clean.length} draft${clean.length === 1 ? '' : 's'}?`, body: `Each one is really sent, as written. Refunds and cancels are NOT run.${drafts.length > clean.length ? ` ${drafts.length - clean.length} draft(s) with a warning are left for you to check.` : ''}`, icon: 'check-check', tone: 'green', confirm: `Send ${clean.length} email${clean.length === 1 ? '' : 's'}` }))) return;
    $('#approveAll').disabled = true;
    try {
      const r = await B.act({ type: 'approve_all', store_id: S.store.id }); await reload();
      if (r.left) toast(`${r.left} more ${r.left === 1 ? 'draft is' : 'drafts are'} still waiting. Press the button again to go on.`, '', 'info');
      if (r.failed.length || r.held.length) await modal({ title: `${r.sent} sent · ${r.failed.length} failed · ${r.held.length} held back`, icon: r.failed.length ? 'alert-triangle' : 'check-check', tone: r.failed.length ? 'red' : 'amber', confirm: 'OK', cancel: '', wide: true,
        html: `<div class="modal-details">${[...r.failed.map((x) => ['Failed', x]), ...r.held.map((x) => ['Held back', x])].map(([k, x]) => `<div><span>${k}: ${esc(x.who)}</span><b>${esc(x.why)}</b></div>`).join('')}</div><p class="muted">Failed and held-back drafts are still under Needs You.</p>` });
      else toast(`${r.sent} email${r.sent === 1 ? '' : 's'} sent`, '', 'send');
    } catch (e) { fail(e); }
    $('#approveAll').disabled = false;
  };
  // Shortcuts: next, back, approve, edit, skip, open
  document.addEventListener('keydown', (e) => {
    if (S.view !== 'needs' || e.metaKey || e.ctrlKey || e.altKey || $('.modal-overlay')) return;
    if (e.target.matches('input, textarea, select')) { if (e.key === 'Escape') e.target.blur(); return; }
    const list = cards(), card = list[S.focus], k = e.key.toLowerCase(); if (!list.length) return;
    if (k === 'j') { S.focus = Math.min(list.length - 1, S.focus + 1); markFocus(); }
    else if (k === 'k') { S.focus = Math.max(0, S.focus - 1); markFocus(); }
    else if (k === 'a') $('[data-do="send"]', card)?.click();
    else if (k === 'e') { e.preventDefault(); $('.reply-edit', card)?.focus(); }
    else if (k === 's') $('[data-do="skip"]', card)?.click();
    else if (k === 'o') $('[data-do="open"]', card)?.click();
  });

  // ---------------- Paste an Email ----------------
  $('#pasteClear').onclick = () => { $('#pasteText').value = ''; $('#pasteEmail').value = ''; $('#pasteSubject').value = ''; $('#pasteResult').innerHTML = '<div class="empty"><i data-lucide="mail-question"></i><p>The order, membership and reply will show here.</p></div>'; icons(); };
  $('#pasteGo').onclick = async () => {
    const text = $('#pasteText').value; if (text.trim().length < 3) return toast('Paste the customer\'s email first.', 'red', 'clipboard-x');
    const btn = $('#pasteGo'); btn.disabled = true; $('#pasteResult').innerHTML = '<div class="empty"><i data-lucide="loader"></i><p>Looking up the order and writing the reply…</p></div>'; icons();
    try {
      const r = await B.admin({ action: 'paste', store_id: S.store.id, text, customer_email: $('#pasteEmail').value.trim(), subject: $('#pasteSubject').value.trim() });
      const t = (await refreshTicket(r.ticket_id)) || S.tickets.find((x) => x.id === r.ticket_id);
      renderPasteResult(t, r.note);
    } catch (e) { $('#pasteResult').innerHTML = `<div class="empty"><i data-lucide="alert-triangle"></i><p>${esc(e.message)}</p></div>`; if (e.info?.need_email) $('#pasteEmail').focus(); icons(); }
    btn.disabled = false;
  };
  function renderPasteResult(t, note) {
    const el = $('#pasteResult'); if (!t) { el.innerHTML = '<div class="empty"><i data-lucide="alert-triangle"></i><p>Saved, but it could not be shown. Look under Inbox.</p></div>'; return icons(); }
    el.innerHTML = `<div class="card-head"><div><h3>${esc(t.customer.email)}</h3><div class="ticket-tags">${catTag(t)}${statusTag(t)}</div></div></div>
      ${note ? `<div class="action-box"><i data-lucide="info"></i><div>${esc(note)}</div></div>` : ''}${factsPanel(t)}${flagList(t.flags)}
      ${t.draft ? `<div class="reply-box"><div class="muted" style="font-size:12px;margin-bottom:6px"><i data-lucide="sparkles" class="ic"></i> Reply. Edit it if needed, then copy it into your inbox.</div><textarea rows="9" class="reply-edit" id="pasteReply">${esc(t.draft)}</textarea>
        <div class="approval-actions"><button class="btn green" id="pasteCopy"><i data-lucide="copy"></i>Copy reply</button>${isBlocked(t) ? '' : '<button class="btn ghost" id="pasteSent"><i data-lucide="check"></i>I sent it</button>'}<button class="btn ghost" id="pasteOpen"><i data-lucide="maximize-2"></i>Open thread</button></div></div>` : `<button class="btn ghost" id="pasteOpen"><i data-lucide="maximize-2"></i>Open thread</button>`}`;
    if ($('[data-link-order]', el)) $('[data-link-order]', el).onclick = () => linkOrder(t, () => renderPasteResult(S.tickets.find((x) => x.id === t.id) || t));
    if ($('#pasteCopy')) $('#pasteCopy').onclick = () => copyReply(t, $('#pasteReply').value);
    if ($('#pasteSent')) $('#pasteSent').onclick = () => sendTicket(t, $('#pasteReply').value).then(() => { $('#pasteSent')?.remove(); }).catch(fail);
    $('#pasteOpen').onclick = () => { S.sel = t.id; inboxF.status = 'all'; go('inbox'); };
    icons();
  }

  // ---------------- Facts beside the thread: customer, order, membership, past refunds ----------------
  const unpaid = (c) => (c.state === 'scheduled' ? ' <span class="tag">planned, not charged</span>' : c.state === 'not_confirmed' ? ' <span class="tag amber">no proof it was paid</span>' : '');
  function factsPanel(t) {
    const f = t.facts || {}, o = t.orderVerified ? f.order : null, m = f.membership, past = f.pastActions || [];
    const row = (l, v) => `<div class="ctx"><div class="ctx-l">${l}</div><div class="ctx-v">${v}</div></div>`;
    const orderHtml = o ? row('<i data-lucide="shopping-bag"></i>Order', `${esc(o.name)} · $${esc(o.total)}`) + row('<i data-lucide="package"></i>Item', esc(o.product)) + row('<i data-lucide="truck"></i>Status', `${esc(String(o.fulfillment || '').toLowerCase().replace(/_/g, ' '))}${o.trackingUrl && /^https?:\/\//.test(o.trackingUrl) ? ` · <a class="link" href="${esc(o.trackingUrl)}" target="_blank" rel="noopener noreferrer">tracking</a>` : ''}`) + row('<i data-lucide="map-pin"></i>Ships to', esc(o.address || '—'))
      : row('<i data-lucide="search-x"></i>Order', f.orderMismatch ? 'They gave an order number that belongs to a different email address. Nothing about it is shared.' : f.ordersBlocked ? 'Shopify is not letting the app read orders yet.' : 'No order found for this email address.') + (owner() && t.status !== 'resolved' && t.customer.email && !demo ? '<button class="btn ghost sm" data-link-order="1"><i data-lucide="link"></i>Link an order…</button>' : '');
    const subs = m?.memberships || [];
    const memHtml = m ? row('<i data-lucide="crown"></i>Membership', subs.length ? subs.map((s) => `${esc(s.status || '?')}${s.price ? ' · ' + usd(s.price.amount) : ''}${s.status === 'active' && s.nextBillingAt ? ' · next charge ' + esc(fmtDate(s.nextBillingAt)) : ''}`).join('<br>') : 'None')
      + row('<i data-lucide="receipt"></i>Charges', (m.charges || []).slice(0, 4).map((c) => `${esc(fmtDate(c.createdAt))} · ${c.total ? usd(c.total.amount) : '—'}${unpaid(c)}${c.refunded ? ` <span class="tag green">refunded ${usd(c.refunded.amount)}</span>` : ''}${c.chargedBack ? ' <span class="tag red">disputed</span>' : ''}`).join('<br>') || 'None')
      : '';
    const pastHtml = past.length ? row('<i data-lucide="history"></i>Done before', past.map((a) => `${esc(TODO_LABEL[a.type] || a.type)}${a.amountCents ? ' ' + usd(a.amountCents) : ''} · ${esc(fmtDate(a.at))}`).join('<br>')) : '';
    return `<div class="context-box facts">${row('<i data-lucide="user"></i>Customer', `${esc(t.customer.name)}<br><span class="muted">${esc(t.customer.email)}</span>`)}${orderHtml}${memHtml}${pastHtml}</div>`;
  }

  // The order and membership are looked up again when a thread is opened, so what you see is never old. What you are typing is not touched.
  const factsSeen = new Map();
  async function freshFacts(t, root, after) {
    if (demo || t.status === 'skipped' || Date.now() - (factsSeen.get(t.id) || 0) < 120000) return;
    factsSeen.set(t.id, Date.now());
    let r; try { r = await B.act({ type: 'refresh_facts', ticket_id: t.id }); } catch { return; }      // the saved facts stay
    if (!r.facts) return;
    for (const x of new Set([t, S.tickets.find((y) => y.id === t.id)].filter(Boolean))) { x.facts = r.facts; x.orderVerified = !!r.facts.orderVerified; x.order = (r.facts.order?.name || '').replace('#', ''); }
    const box = $('.facts', root); if (S.sel !== t.id || !box) return;
    box.outerHTML = factsPanel(t); after(); icons();
  }

  // They bought with a different address than they write from. The owner can vouch for the order by hand.
  async function linkOrder(t, rerender) {
    const v = await formModal({ title: 'Link an order', icon: 'link', confirm: 'Link it', intro: `Only do this when you are sure the person writing from <b>${esc(t.customer.email)}</b> may know about this order. The reply can then use its items, tracking and address.`, fields: [{ key: 'n', label: 'Order number', plain: 'The order number', placeholder: '#48213', required: true }] });
    if (!v) return;
    try { const r = await B.admin({ action: 'link_order', store_id: S.store.id, ticket_id: t.id, order_number: v.n }); toast(`Linked ${r.order.name} (bought with ${r.order.email || 'no email'}). Writing a new draft…`, '', 'link'); await redraft(t.id); await refreshTicket(t.id); rerender(); } catch (e) { fail(e); }
  }

  // ---------------- Inbox ----------------
  const inboxF = { reply: 'all', q: '', date: 'all', from: '', to: '', status: 'active', cat: 'all', page: 1, size: 10 };
  function pager(el, total, st, rerender) {
    const pages = Math.max(1, Math.ceil(total / st.size)); if (st.page > pages) st.page = pages;
    el.innerHTML = total <= st.size ? '' : `<button class="btn ghost sm" data-p="-1" ${st.page <= 1 ? 'disabled' : ''}><i data-lucide="chevron-left"></i>Prev</button><span>Page ${st.page} of ${pages}</span><button class="btn ghost sm" data-p="1" ${st.page >= pages ? 'disabled' : ''}>Next<i data-lucide="chevron-right"></i></button>`;
    $$('[data-p]', el).forEach((b) => (b.onclick = () => { st.page += +b.dataset.p; rerender(); window.scrollTo({ top: 0 }); }));
  }
  const sizeSelect = (id) => `<select id="${id}" title="Per page"><option value="10">10 / page</option><option value="50">50 / page</option><option value="100">100 / page</option></select>`;
  function inDate(t) {
    const age = Date.now() - t.time;
    if (inboxF.date === 'today') return new Date(t.time).toDateString() === new Date().toDateString();
    if (inboxF.date === '7') return age < 7 * 86400000; if (inboxF.date === '30') return age < 30 * 86400000;
    if (inboxF.date === 'custom') { if (inboxF.from && t.time < new Date(inboxF.from + 'T00:00')) return false; if (inboxF.to && t.time > new Date(inboxF.to + 'T23:59:59')) return false; }
    return true;
  }
  function renderInbox(keep) {
    const bar = $('#inboxFilters');
    if (!bar.dataset.built || bar.dataset.cats !== String(S.cats.length)) {
      bar.dataset.built = 1; bar.dataset.cats = String(S.cats.length);
      bar.innerHTML = `<div class="reply-tabs" id="replyTabs"></div><div class="search full"><i data-lucide="search"></i><input id="inboxQ" placeholder="Name, email, order #, words…" value="${esc(inboxF.q)}"></div>
        <div class="filter-row">
          <select id="fDate"><option value="all">All dates</option><option value="today">Today</option><option value="7">Last 7 days</option><option value="30">Last 30 days</option><option value="custom">Pick dates…</option></select>
          <select id="fStatus"><option value="active">Everything but skipped</option><option value="pending">Drafts waiting</option><option value="escalated">Needs you</option><option value="open">Working on it</option><option value="resolved">Done</option><option value="skipped">Skipped (auto-replies, bounces…)</option><option value="all">All</option></select>
          <select id="fCat"><option value="all">All types</option>${S.cats.map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('')}</select>${sizeSelect('fSize')}</div>
        <div class="filter-row" id="customDates" style="display:none"><input type="date" id="fFrom"><input type="date" id="fTo"></div><div class="muted" id="inboxCount"></div>`;
      $('#inboxQ').oninput = (e) => { inboxF.q = e.target.value; inboxF.page = 1; renderInbox(); clearTimeout(searchTimer); searchTimer = setTimeout(deepSearch, 400); };
      const on = (id, key, fn) => ($(id).onchange = (e) => { inboxF[key] = fn ? fn(e.target.value) : e.target.value; inboxF.page = 1; renderInbox(); });
      on('#fDate', 'date'); on('#fStatus', 'status'); on('#fCat', 'cat'); on('#fFrom', 'from'); on('#fTo', 'to'); on('#fSize', 'size', Number);
    }
    $('#fStatus').value = inboxF.status; $('#customDates').style.display = inboxF.date === 'custom' ? 'flex' : 'none';
    const q = inboxF.q.trim().toLowerCase();
    let pool = S.tickets; if (q.length >= 3 && S.found) { const have = new Set(pool.map((t) => t.id)); pool = [...pool, ...S.found.filter((t) => !have.has(t.id))]; }
    const base = pool.filter((t) => (inboxF.status === 'all' || (inboxF.status === 'active' ? t.status !== 'skipped' : t.status === inboxF.status)) && (inboxF.cat === 'all' || t.category === inboxF.cat) && inDate(t) &&
      (!q || (t.customer.name + ' ' + t.subject + ' ' + t.order + ' ' + t.customer.email + ' ' + t.product + ' ' + t.thread.map((m) => m.text).join(' ')).toLowerCase().includes(q))).sort((a, b) => b.updated - a.updated);
    const count = (k) => base.filter((t) => replyState(t) === k).length;
    $('#replyTabs').innerHTML = [['all', 'All', base.length], ['needs', 'Needs reply', count('needs')], ['replied', 'Replied', count('replied')]].map(([k, l, n]) => `<button class="chip ${inboxF.reply === k ? 'active' : ''}" data-r="${k}">${l} · ${n}</button>`).join('');
    $$('#replyTabs .chip').forEach((b) => (b.onclick = () => { inboxF.reply = b.dataset.r; inboxF.page = 1; renderInbox(); }));
    const list = base.filter((t) => inboxF.reply === 'all' || replyState(t) === inboxF.reply);
    $('#inboxCount').textContent = `${list.length} thread${list.length === 1 ? '' : 's'}${S.more ? ' loaded so far' : ''}`;
    pager($('#inboxPager'), list.length, inboxF, renderInbox);
    $('#ticketList').innerHTML = list.slice((inboxF.page - 1) * inboxF.size, inboxF.page * inboxF.size).map((t) => { const lm = t.thread[t.thread.length - 1]; return `<li class="ticket ${replyState(t) === 'needs' ? 'needs-reply' : ''} ${S.sel === t.id ? 'active' : ''}" data-id="${esc(t.id)}"><div class="ticket-top"><span class="ticket-name">${esc(t.customer.name)}</span><span class="feed-time">${esc(fmtDate(t.updated))}</span></div><div class="ticket-subj">${esc(t.subject)}</div><div class="ticket-last muted">${lm?.from === 'us' ? 'You: ' : ''}${esc((lm?.text || '').replace(/\s+/g, ' ').slice(0, 90))}</div><div class="ticket-tags">${replyTag(t)}${t.status === 'skipped' ? '' : catTag(t)}${t.thread.length > 1 ? `<span class="tag"><i data-lucide="messages-square"></i>${t.thread.length}</span>` : ''}${t.thread.some((m) => m.attachments?.length) ? '<span class="tag"><i data-lucide="paperclip"></i></span>' : ''}</div></li>`; }).join('')
      || `<li class="empty" style="padding:26px"><i data-lucide="inbox"></i><p>${S.tickets.length ? 'No threads match. Clear the search or change the filters.' : 'No emails yet. Connect an inbox on the Connect page, or try Paste an Email.'}</p></li>`;
    $$('#ticketList .ticket').forEach((el) => (el.onclick = () => { S.sel = el.dataset.id; renderInbox(); if (innerWidth < 820) $('#ticketDetail').scrollIntoView({ behavior: 'smooth' }); }));
    $('#inboxOlder').innerHTML = S.more ? '<button class="btn ghost sm" id="olderBtn" style="width:100%;justify-content:center;margin-top:8px"><i data-lucide="history"></i>Load older emails</button>' : '';
    if (S.more) $('#olderBtn').onclick = async () => { try { const r = await B.loadOlder(S.store.id, S.oldest); const have = new Set(S.tickets.map((t) => t.id)); if (r.tickets.length) S.oldest = r.tickets[r.tickets.length - 1].updated.toISOString(); S.tickets.push(...r.tickets.filter((t) => !have.has(t.id))); S.more = r.more; renderInbox(); } catch (e) { fail(e); } };
    const t = pool.find((x) => x.id === S.sel);
    // on a self-refresh the open thread is left alone unless it changed
    if (keep !== true || threadSig(t) !== S.detailSig) showDetail($('#ticketDetail'), t, renderInbox);
    S.detailSig = threadSig(t); S.shown = listSig(); remember('psa_sel', S.sel || '');
    icons();
  }

  // ---------------- Thread detail ----------------
  const openThreads = new Set(), moreDrafts = new Map();      // what was typed in "send another" survives a redraw
  function attachmentsHtml(m) {
    if (!m.attachments?.length) return '';
    return `<div class="atts">${m.attachments.map((a) => a.saved ? `<button class="att" data-att="${esc(a.id)}" data-img="${a.isImage ? 1 : ''}"><i data-lucide="${a.isImage ? 'image' : 'file-text'}"></i><span>${esc(a.filename)}</span><small>${Math.max(1, Math.round((a.size || 0) / 1024))} KB</small></button>` : `<span class="att off" title="This file type is not kept, for safety. Only its name is shown."><i data-lucide="file-x"></i><span>${esc(a.filename)}</span><small>not kept</small></span>`).join('')}</div>`;
  }
  function renderThread(t) {
    const msgs = t.thread, n = msgs.length, fromCust = msgs.filter((m) => m.from === 'customer').length;
    if (!n) return '<p class="muted">No messages.</p>';
    const last = msgs[n - 1], expanded = openThreads.has(t.id) || n <= 4, waiting = replyState(t) === 'needs';
    const summary = `<div class="thread-summary"><div class="ts-item"><i data-lucide="mail"></i><b>${n}</b> message${n === 1 ? '' : 's'}</div><div class="ts-item"><i data-lucide="user"></i>${fromCust} from customer</div><div class="ts-item"><i data-lucide="reply"></i>${n - fromCust} from you</div>
      <div class="ts-status ${waiting ? 'wait' : 'ok'}"><i data-lucide="${waiting ? 'hourglass' : 'check-circle-2'}"></i>${waiting ? 'Needs reply' : t.status === 'skipped' ? 'Skipped' : 'Replied'}</div>${n > 4 ? `<button class="ts-toggle" data-thread-toggle="1">${expanded ? 'Collapse' : 'Expand all'}</button>` : ''}</div>`;
    const who = (m) => (m.from === 'us' ? (m.by === 'ai' ? 'AI · sent on its own' : m.unchanged ? 'You · approved AI draft' : 'You') : esc(t.customer.name));
    const card = (m, i) => `<div class="tmsg ${m.from === 'us' ? 'us' : 'cust'} ${i === n - 1 ? 'latest' : ''}"><div class="tmsg-dot">${m.from === 'us' ? '<i data-lucide="store"></i>' : esc(initials(t.customer.name))}</div>
      <div class="tmsg-card"><div class="tmsg-head"><b>${who(m)}</b>${i === n - 1 ? '<span class="tag blue">Latest</span>' : ''}<span class="tmsg-num">#${i + 1}</span><span class="tmsg-time">${esc(fmtFull(m.time))}</span></div><p>${esc(m.text)}</p>${attachmentsHtml(m)}</div></div>`;
    const items = expanded ? msgs.map(card) : [card(msgs[0], 0), `<button class="tcollapsed" data-thread-toggle="1"><i data-lucide="chevrons-up-down"></i>Show ${n - 3} earlier message${n - 3 === 1 ? '' : 's'}</button>`, card(msgs[n - 2], n - 2), card(msgs[n - 1], n - 1)];
    return summary + `<div class="tline">${items.join('')}</div>`;
  }
  function showDetail(root, t, rerender) {
    if (!t) { root.innerHTML = '<div class="empty"><i data-lucide="mail-open"></i><p>Tap an email to see the whole thread</p></div>'; return; }
    const copyBtn = (v, l) => (v ? `<button class="copy" data-copy="${esc(v)}" data-label="${l}"><span>${esc(v)}</span><i data-lucide="copy"></i></button>` : '');
    const done = ['resolved', 'skipped'].includes(t.status), blockedNow = isBlocked(t), paste = t.source === 'paste';
    const lastMsg = t.thread[t.thread.length - 1], canSendMore = done && t.status !== 'skipped' && !paste && lastMsg?.from === 'us';
    root.innerHTML = `<div class="thread-head"><h3>${esc(t.subject)}</h3><div class="row gap" style="flex-wrap:wrap;margin-top:6px">${t.status === 'skipped' ? `<span class="tag">${esc(t.skipReason || 'Skipped')}</span>` : catTag(t)}${statusTag(t)}${paste ? '<span class="tag blue"><i data-lucide="clipboard-paste"></i>Pasted</span>' : ''}</div></div>
      ${t.escalateReason && !done ? `<div class="why"><i data-lucide="siren"></i>${esc(t.escalateReason)}</div>` : ''}
      <div class="copy-row">${copyBtn(t.customer.name, 'name')}${copyBtn(t.order ? '#' + t.order : '', 'order number')}${copyBtn(t.customer.email, 'email')}</div>
      <div class="thread-grid"><div>${renderThread(t)}</div><aside>${t.status === 'skipped' ? '' : factsPanel(t)}${t.status === 'skipped' ? '' : `<div class="actions-panel" id="actionsPanel"><button class="btn ghost sm" id="loadActions" style="width:100%;justify-content:center"><i data-lucide="hand"></i>Refund, cancel and to-dos</button></div>`}</aside></div>
      ${done ? (t.status === 'skipped' ? '<p class="muted" style="margin-top:12px">This email was not answered on purpose. If it does need a reply, press the button.</p><button class="btn ghost sm" id="unskip"><i data-lucide="refresh-cw"></i>Write a draft anyway</button>' : canSendMore ? `<div class="reply-box"><div class="muted" style="font-size:12px;margin-bottom:6px">Replied. Want to add something? Send another message.</div><textarea rows="4" class="reply-edit" id="moreReply" placeholder="Write another message…">${esc(moreDrafts.get(t.id) || '')}</textarea><div class="approval-actions"><button class="btn green" id="moreSend"><i data-lucide="send"></i>Send another</button></div></div>` : '') : `
      <div class="reply-box">${flagList(t.flags)}<div class="muted" style="font-size:12px;margin-bottom:6px"><i data-lucide="sparkles" class="ic"></i> ${t.draft ? 'AI draft. Edit it if needed. An edited reply is saved as an example for next time.' : 'No draft yet. Write the reply here.'}</div>
        <textarea rows="8" class="reply-edit" id="detailReply">${esc(t.draft)}</textarea>
        <div class="approval-actions">${paste ? '<button class="btn green" data-d="copy"><i data-lucide="copy"></i>Copy reply</button><button class="btn ghost" data-d="send"><i data-lucide="check"></i>I sent it</button>' : `<button class="btn green" data-d="send"><i data-lucide="send"></i>Send reply</button>`}<button class="btn ghost" data-d="coach"><i data-lucide="message-square-plus"></i>Tell the AI</button><button class="btn ghost" data-d="redraft"><i data-lucide="refresh-cw"></i>New draft</button><button class="btn red" data-d="skip"><i data-lucide="x"></i>Skip</button></div>
        ${blockedNow ? '<p class="muted" style="margin-top:8px"><i data-lucide="info" class="ic"></i> Do the refund, cancel or other step in the Actions box first. The reply unlocks by itself.</p>' : ''}</div>`}`;
    if ($('#moreSend', root)) {
      const box = $('#moreReply', root); box.oninput = () => moreDrafts.set(t.id, box.value);
      $('#moreSend', root).onclick = (e) => { const text = box.value.trim(); if (!text) return toast('Write your message first.', 'red'); armThenSend(e.currentTarget, () => sendMore(t, text, lastMsg.id).then(rerender)); };
    }
    $$('[data-thread-toggle]', root).forEach((b) => (b.onclick = () => { openThreads.has(t.id) ? openThreads.delete(t.id) : openThreads.add(t.id); rerender(); }));
    $$('[data-att]', root).forEach((b) => (b.onclick = () => openAttachment(b)));
    if ($('#loadActions', root)) { $('#loadActions', root).onclick = () => loadActions(t, rerender); if (t.suggestedAction || blockedNow || (S.data?.todos || []).some((a) => a.ticket_id === t.id)) loadActions(t, rerender); }
    const bindLink = () => { if ($('[data-link-order]', root)) $('[data-link-order]', root).onclick = () => linkOrder(S.tickets.find((x) => x.id === t.id) || t, rerender); };
    bindLink();
    freshFacts(t, root, bindLink);
    if ($('#unskip', root)) $('#unskip', root).onclick = () => redraft(t.id).then(() => refreshTicket(t.id)).then(rerender).catch(fail);
    $$('[data-d]', root).forEach((b) => (b.onclick = () => {
      const text = $('#detailReply', root).value;
      if (b.dataset.d === 'copy') return copyReply(t, text);
      if (b.dataset.d === 'skip') return skipTicket(t).then((ok) => ok && rerender()).catch(fail);
      if (b.dataset.d === 'coach') { b.disabled = true; return coach(t).then((ok) => ok && rerender()).catch(fail).finally(() => (b.disabled = false)); }
      if (b.dataset.d === 'redraft') { b.disabled = true; return redraft(t.id).then(() => refreshTicket(t.id)).then(rerender).catch(fail).finally(() => (b.disabled = false)); }
      if (b.dataset.d === 'send') armThenSend(b, () => sendTicket(t, text).then(rerender));
    }));
    // photos: the first few images are shown right away
    $$('[data-att][data-img="1"]', root).slice(0, 4).forEach((b) => openAttachment(b));
  }
  async function openAttachment(btn) {
    if (btn.dataset.busy) return; btn.dataset.busy = 1;
    try {
      const r = await B.admin({ action: 'attachment_url', store_id: S.store.id, attachment_id: btn.dataset.att });
      if (!/^https:\/\//.test(r.url)) throw new Error('Bad link');
      if (btn.dataset.img) { const img = document.createElement('img'); img.className = 'photo'; img.alt = r.filename || 'Photo from the customer'; img.loading = 'lazy'; img.referrerPolicy = 'no-referrer'; img.src = r.url; const a = document.createElement('a'); a.href = r.url; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.appendChild(img); btn.replaceWith(a); }
      else window.open(r.url, '_blank', 'noopener,noreferrer');
    } catch (e) { fail(e); }
    delete btn.dataset.busy;
  }

  // ---------------- Actions: refund, cancel, to-dos. Only when a person clicks. ----------------
  const ACT_STATUS = { done: ['green', 'check', 'Done'], done_manual: ['green', 'check', 'Ticked off'], todo: ['amber', 'square', 'To do'], running: ['blue', 'loader', 'Running'], unknown: ['red', 'circle-help', 'Not sure'], failed: ['', 'x', 'Did not happen'] };
  async function loadActions(t, rerender) {
    const box = $('#actionsPanel'); if (!box) return;
    box.innerHTML = '<p class="muted"><i data-lucide="loader" class="ic"></i> Reading charges and memberships…</p>'; icons();
    let p; try { p = await B.act({ type: 'action_preview', ticket_id: t.id }); } catch (e) { box.innerHTML = `<p class="muted">${esc(e.message)}</p>`; return; }
    const m = p.membership, can = owner();
    const subs = (m?.memberships || []).map((s) => `<div class="act-row"><div><b>Membership</b> <span class="tag ${s.status === 'active' ? 'amber' : ''}">${esc(s.status || '?')}</span><p class="muted">${s.price ? usd(s.price.amount) : ''}${s.billingFrequency ? ' every ' + esc(s.billingFrequency) : ''}${s.status === 'active' && s.nextBillingAt ? ' · next charge ' + esc(fmtDate(s.nextBillingAt)) : ''}</p></div>${!['canceled', 'never_enrolled', 'never_approved'].includes(s.status) && can && p.reign.canCancel !== false ? `<button class="btn amber sm" data-cancel="${esc(s.id)}"><i data-lucide="crown"></i>Cancel</button>` : ''}</div>`).join('');
    const charges = (m?.charges || []).slice(0, 8).map((c) => `<div class="act-row"><div><b>${c.total ? usd(c.total.amount) : '—'}</b> <span class="muted">${esc(fmtDate(c.createdAt))}${c.isMembership ? ' · membership' : ''}${c.shopifyOrderNumber ? ' · order #' + esc(c.shopifyOrderNumber) : ''}</span><p class="muted">${c.chargedBack ? 'Disputed with the bank. Do not refund.' : c.state === 'scheduled' ? 'Planned for this date. Not charged.' : c.state === 'not_confirmed' ? 'Nothing shows this went through.' : c.refunded ? `Already refunded ${usd(c.refunded.amount)} · ${usd(c.refundable)} left` : 'Nothing refunded yet'}</p></div>${c.refundable > 0 && can && p.reign.canRefund !== false ? `<button class="btn amber sm" data-refund="${esc(c.orderId)}" data-max="${Number(c.refundable)}"><i data-lucide="badge-dollar-sign"></i>Refund…</button>` : ''}</div>`).join('');
    const hist = (p.actions || []).map((a) => { const s = ACT_STATUS[a.status] || ['', 'circle', a.status]; return `<div class="act-row hist" data-action="${esc(a.id)}"><div><span class="tag ${s[0]}"><i data-lucide="${s[1]}"></i>${s[2]}</span> <b>${esc(TODO_LABEL[a.type] || a.type)}${a.amount_cents ? ' ' + usd(a.amount_cents) : ''}</b><p class="muted">${esc(a.note || '')}${a.provider_ref ? ` <span class="proof">Proof: ${esc(a.provider_ref)}</span>` : ''}</p></div>
      <div class="row gap">${can && a.status === 'unknown' ? '<button class="btn amber sm" data-a="check">Check</button>' : ''}${can && ['unknown', 'failed'].includes(a.status) && a.can_retry ? '<button class="btn ghost sm" data-a="retry">Try again (safe)</button>' : ''}${can && ['todo', 'unknown'].includes(a.status) ? '<button class="btn green sm" data-a="tick">Tick off</button>' : ''}${can && ['todo', 'unknown'].includes(a.status) ? '<button class="btn ghost sm" data-a="dismiss">Dismiss</button>' : ''}</div></div>`; }).join('');
    box.innerHTML = `<h3 class="sec"><i data-lucide="hand"></i>Actions</h3><p class="muted">Nothing here runs unless you click.${p.reign.sandbox ? ' <b>Reign SANDBOX: no real money.</b>' : ''}</p>
      ${!p.reign.connected ? '<div class="action-box"><i data-lucide="plug-zap"></i><div>Reign is not connected, so refunds and cancels are done by hand inside Reign. Add a to-do here and tick it off when done.</div></div>' : p.reign.error ? `<div class="action-box"><i data-lucide="alert-triangle"></i><div>${esc(p.reign.error)}</div></div>` : !m ? '<p class="muted">Reign has no customer with this email address.</p>' : ''}
      ${subs}${charges}
      ${can ? `<div class="row gap" style="flex-wrap:wrap;margin-top:8px">${!p.reign.connected || p.reign.canRefund === false ? '<button class="btn ghost sm" data-todo="refund">+ To-do: refund in Reign</button>' : ''}${!p.reign.connected || p.reign.canCancel === false ? '<button class="btn ghost sm" data-todo="cancel_vip">+ To-do: cancel in Reign</button>' : ''}<button class="btn ghost sm" data-todo="replacement">+ To-do: send replacement</button><button class="btn ghost sm" data-todo="cancel_order">+ To-do: cancel the order in Shopify</button>${p.order ? '<button class="btn ghost sm" data-address="1">Change address…</button>' : ''}</div>` : '<p class="muted">Only the store owner can refund, cancel or change orders.</p>'}
      ${hist ? `<h3 class="sec" style="margin-top:14px"><i data-lucide="history"></i>For this customer</h3>${hist}` : ''}`;
    icons();
    const after = async (r) => { toast(r.message || (r.already ? 'Already done.' : 'Done'), r.ok === false ? 'red' : '', r.ok === false ? 'circle-help' : 'check-circle'); await refreshTicket(t.id); await reload(true); rerender(); };
    $$('[data-refund]', box).forEach((b) => (b.onclick = async () => {
      const max = Number(b.dataset.max);
      const v = await formModal({ title: 'Refund through Reign', icon: 'badge-dollar-sign', tone: 'amber', confirm: 'Next', intro: `Customer: <b>${esc(t.customer.name)}</b> (${esc(t.customer.email)}).<br>The most that can still be refunded on this charge is <b>${usd(max)}</b>.`, fields: [{ key: 'amount', label: 'Amount to refund ($)', plain: 'An amount', value: (max / 100).toFixed(2), required: true }] });
      if (!v) return; const cents = Math.round(Number(String(v.amount).replace(/[^0-9.]/g, '')) * 100);
      if (!cents || cents < 1) return toast('Enter an amount above $0.', 'red'); if (cents > max) return toast(`The most that can be refunded is ${usd(max)}.`, 'red');
      if (!(await modal({ title: `Refund ${usd(cents)}?`, body: 'The money goes back to the customer through Reign. This cannot be undone.', icon: 'badge-dollar-sign', tone: 'red', confirm: `Yes, refund ${usd(cents)}`, details: [['Customer', t.customer.name], ['Amount', usd(cents)], ['Through', p.reign.sandbox ? 'Reign SANDBOX (no real money)' : 'Reign (real money)']] }))) return;
      b.disabled = true; const go = (extra = {}) => B.act({ type: 'refund', ticket_id: t.id, reign_order_id: b.dataset.refund, amount_cents: cents, ...extra });
      try {
        let r = await go();
        // part of this charge was refunded before: one more refund has to be a clear choice, never a double click
        if (r.already && ['done', 'done_manual'].includes(r.status) && r.action && Number(r.refundable) >= cents) {
          if (!(await modal({ title: 'Refund this charge a second time?', body: `${r.action.amount_cents ? usd(r.action.amount_cents) : 'Something'} was already refunded on this charge on ${fmtDate(r.action.confirmed_at || r.action.created_at)}. This would send another ${usd(cents)}.`, icon: 'badge-dollar-sign', tone: 'red', confirm: `Yes, refund ${usd(cents)} more` }))) return;
          r = await go({ again_after: r.action.id });
        }
        await after(r);
      } catch (e) { fail(e); } finally { b.disabled = false; }
    }));
    $$('[data-cancel]', box).forEach((b) => (b.onclick = async () => {
      if (!(await modal({ title: 'Cancel this membership?', body: 'It is cancelled in Reign right away, so there are no further charges. Only this one membership is touched.', icon: 'crown', tone: 'red', confirm: 'Yes, cancel it', details: [['Customer', t.customer.name], ['Through', p.reign.sandbox ? 'Reign SANDBOX' : 'Reign']] }))) return;
      b.disabled = true; B.act({ type: 'cancel_membership', ticket_id: t.id, subscription_id: b.dataset.cancel }).then(after).catch(fail).finally(() => (b.disabled = false));
    }));
    $$('[data-todo]', box).forEach((b) => (b.onclick = () => B.act({ type: 'todo', ticket_id: t.id, todo_type: b.dataset.todo }).then((r) => after({ ...r, message: r.already ? 'That is already on the to-do list.' : 'Added to your to-dos. Tick it off when it is done.' })).catch(fail)));
    $$('[data-address]', box).forEach((b) => (b.onclick = async () => {
      const v = await formModal({ title: `Change address on ${p.order.name}`, icon: 'map-pin', confirm: 'Change it in Shopify', intro: `Now: ${esc(p.order.address || '—')}. This only works before the order ships.`, fields: [{ key: 'address1', label: 'Street', plain: 'Street', required: true }, { key: 'address2', label: 'Apt, suite', optional: true }, { key: 'city', label: 'City', plain: 'City', required: true }, { key: 'provinceCode', label: 'State (2 letters)', plain: 'State', required: true }, { key: 'zip', label: 'Zip', plain: 'Zip', required: true }] });
      if (v) B.act({ type: 'change_address', ticket_id: t.id, address: v }).then(after).catch(fail);
    }));
    $$('[data-a]', box).forEach((b) => (b.onclick = async () => { if (b.dataset.a === 'retry' && !(await okRetry())) return; b.disabled = true; B.act({ type: b.dataset.a, action_id: b.closest('[data-action]').dataset.action }).then(after).catch(fail).finally(() => (b.disabled = false)); }));
  }

  // ---------------- Live feed ----------------
  const FEED = { received: ['mail', 't-received'], ai: ['brain', 't-ai'], lookup: ['search', 't-lookup'], sent: ['send', 't-sent'], escalated: ['siren', 't-escalated'], draft: ['file-pen-line', 't-draft'], skipped: ['ban', 't-draft'], action: ['mouse-pointer-click', 't-lookup'], error: ['alert-triangle', 't-escalated'], alert: ['bell-ring', 't-escalated'] };
  let feedFilter = 'all';
  // where a tap on a feed line goes: its email thread, or the screen that fixes it
  const feedTarget = (f) => (f.ticket_id ? 'ticket:' + f.ticket_id : /inbox (connected|disconnected)/i.test(f.title) ? 'view:connect' : /inbox|could not read/i.test(f.title) ? 'view:health' : /stuck|needs you/i.test(f.title) ? 'view:needs' : /auto-send/i.test(f.title) ? 'view:automations' : '');
  async function openFeed(target) {
    const [kind, id] = target.split(':'); if (kind === 'view') return go(id);
    try { if (!S.tickets.some((t) => t.id === id) && !(await refreshTicket(id))) return toast('That email was deleted.', 'red'); } catch (e) { return fail(e); }
    S.sel = id; Object.assign(inboxF, { q: '', status: 'all', cat: 'all', date: 'all', reply: 'all' }); S.found = null;
    const at = S.tickets.slice().sort((a, b) => b.updated - a.updated).findIndex((t) => t.id === id); inboxF.page = Math.floor(Math.max(0, at) / inboxF.size) + 1;
    delete $('#inboxFilters').dataset.built; go('inbox'); if (innerWidth < 820) $('#ticketDetail').scrollIntoView({ behavior: 'smooth' });
  }
  for (const sel of ['#liveFeed', '#miniFeed']) for (const ev of ['click', 'keydown']) $(sel).addEventListener(ev, (e) => { if (ev === 'keydown' && e.key !== 'Enter') return; const li = e.target.closest('[data-feed]'); if (li) openFeed(li.dataset.feed); });
  function renderFeed(sel, limit = 100) {
    const el = $(sel); if (!el) return;
    const items = S.feed.filter((f) => sel === '#miniFeed' || feedFilter === 'all' || f.type === feedFilter || (feedFilter === 'error' && f.type === 'alert')).slice(0, limit);
    el.innerHTML = items.map((f) => { const [ic, cls] = FEED[f.type] || FEED.lookup; const to = feedTarget(f); return `<li class="feed-item ${to ? 'go' : ''}" ${to ? `data-feed="${esc(to)}" tabindex="0" role="button"` : ''}><div class="feed-icon ${cls}"><i data-lucide="${ic}"></i></div><div class="feed-body"><div class="feed-title">${esc(f.title)}</div><div class="feed-sub">${esc(f.sub || '')}</div></div><div class="feed-time">${ago(f.created_at)}</div>${to ? '<i data-lucide="chevron-right" class="feed-go"></i>' : ''}</li>`; }).join('') || '<li class="empty" style="padding:24px"><i data-lucide="radio"></i><p>Nothing yet. Every email and every step will show here as it happens.</p></li>';
    icons();
  }
  $$('#feedFilters .chip').forEach((c) => (c.onclick = () => { $$('#feedFilters .chip').forEach((x) => x.classList.remove('active')); c.classList.add('active'); feedFilter = c.dataset.f; renderFeed('#liveFeed'); }));
  setInterval(() => { if (S.view === 'live') renderFeed('#liveFeed'); }, 30000);
  // The live connection can drop without a word (a sleeping laptop, bad wifi). So every 10 seconds the page asks whether
  // anything changed (two tiny reads), and once a minute it reads everything again anyway.
  let seen = null, ticks = 0, checking = false;
  async function check() {
    if (document.hidden || !S.store || !S.data || checking) return;
    checking = true;
    try { const mark = await B.peek(S.store.id); if (mark !== seen || ++ticks >= 6) { seen = mark; ticks = 0; await reload(true); autoShow(); } } catch { /* try again next time */ }
    checking = false;
  }
  setInterval(check, 10000);
  // While the page is open it also asks the server to look in the inbox every 20 seconds (the server alone looks once a minute).
  let scanning = false;
  async function scan() {
    if (demo || document.hidden || !S.store || !S.data || scanning) return;
    scanning = true;
    try { await B.checkNow(S.store.id); await check(); } catch { /* the every-minute check on the server still runs */ }
    scanning = false;
  }
  setInterval(scan, 20000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { ticks = 6; check(); scan(); } });
  window.App.check = check;

  // ---------------- Customers ----------------
  const custF = { q: '', page: 1, size: 10, open: null };
  function renderCustomers() {
    const bar = $('#customerFilters');
    if (!bar.dataset.built) {
      bar.dataset.built = 1;
      bar.innerHTML = `<div class="search full"><i data-lucide="search"></i><input id="custQ" placeholder="Name, email or order #"></div><div class="filter-row"><select id="custSort"><option value="recent">Most recent</option><option value="most">Most emails</option><option value="name">Name A–Z</option></select>${sizeSelect('custSize')}</div><div class="muted" id="custCount"></div>`;
      $('#custQ').oninput = (e) => { custF.q = e.target.value.toLowerCase(); custF.page = 1; renderCustomers(); };
      $('#custSort').onchange = () => { custF.page = 1; renderCustomers(); }; $('#custSize').onchange = (e) => { custF.size = +e.target.value; custF.page = 1; renderCustomers(); };
    }
    const map = {}; S.tickets.filter((t) => t.status !== 'skipped').forEach((t) => { const c = (map[t.customer.email] ||= { ...t.customer, tickets: [] }); c.tickets.push(t); });
    Object.values(map).forEach((c) => { c.tickets.sort((a, b) => b.updated - a.updated); c.last = c.tickets[0].updated; c.msgCount = c.tickets.reduce((a, t) => a + t.thread.length, 0); });
    const sort = $('#custSort').value;
    const list = Object.values(map).filter((c) => !custF.q || (c.name + c.email + c.tickets.map((t) => t.order + t.subject).join(' ')).toLowerCase().includes(custF.q)).sort((a, b) => (sort === 'most' ? b.msgCount - a.msgCount : sort === 'name' ? a.name.localeCompare(b.name) : b.last - a.last));
    $('#custCount').textContent = `${list.length} customer${list.length === 1 ? '' : 's'}`;
    pager($('#customerPager'), list.length, custF, renderCustomers);
    $('#customerList').innerHTML = list.slice((custF.page - 1) * custF.size, custF.page * custF.size).map((c) => `<li class="ticket ${S.selCustomer === c.email ? 'active' : ''}" data-e="${esc(c.email)}"><div class="row gap"><div class="avatar" style="background:${color(c.color)}">${esc(initials(c.name))}</div><div style="flex:1;min-width:0"><div class="ticket-top"><span class="ticket-name">${esc(c.name)}</span><span class="feed-time">${esc(fmtDate(c.last))}</span></div><div class="ticket-subj muted">${esc(c.tickets[0].subject)}</div></div></div><div class="ticket-tags"><span class="tag blue"><i data-lucide="mail"></i>${c.msgCount} emails</span>${c.tickets.some((t) => ['pending', 'escalated'].includes(t.status)) ? '<span class="tag amber">Needs you</span>' : ''}</div></li>`).join('')
      || '<li class="empty" style="padding:26px"><i data-lucide="users"></i><p>No customers yet. They appear here after their first email.</p></li>';
    $$('#customerList .ticket').forEach((el) => (el.onclick = () => { S.selCustomer = el.dataset.e; custF.open = null; renderCustomers(); if (innerWidth < 820) $('#customerDetail').scrollIntoView({ behavior: 'smooth' }); }));
    const c = map[S.selCustomer], det = $('#customerDetail');
    if (!c) { det.innerHTML = '<div class="empty"><i data-lucide="user"></i><p>Select a customer</p></div>'; return icons(); }
    const open = c.tickets.find((t) => t.id === custF.open);
    if (open) { det.innerHTML = '<button class="btn ghost sm" id="custBack" style="margin-bottom:12px"><i data-lucide="arrow-left"></i>All threads</button><div id="custThread"></div>'; $('#custBack').onclick = () => { custF.open = null; renderCustomers(); }; showDetail($('#custThread'), open, renderCustomers); return icons(); }
    const orders = [...new Set(c.tickets.map((t) => t.order).filter(Boolean))];
    det.innerHTML = `<div class="row gap" style="margin-bottom:14px"><div class="avatar" style="background:${color(c.color)};width:56px;height:56px;font-size:18px">${esc(initials(c.name))}</div><div><h3>${esc(c.name)}</h3><p class="muted">First email ${esc(fmtDate(c.tickets[c.tickets.length - 1].time))}</p></div></div>
      <div class="copy-row"><button class="copy" data-copy="${esc(c.email)}" data-label="email"><span>${esc(c.email)}</span><i data-lucide="copy"></i></button>${orders.map((o) => `<button class="copy" data-copy="#${esc(o)}" data-label="order number"><span>#${esc(o)}</span><i data-lucide="copy"></i></button>`).join('')}</div>
      <h3 style="margin:8px 0 10px">Email threads</h3><ul class="ticket-list">${c.tickets.map((t) => { const lm = t.thread[t.thread.length - 1]; return `<li class="ticket thread-row" data-id="${esc(t.id)}"><div class="ticket-top"><span class="ticket-name">${esc(t.subject)}</span><span class="feed-time">${esc(fmtDate(t.updated))}</span></div><div class="ticket-subj muted">${lm?.from === 'us' ? 'You: ' : ''}${esc((lm?.text || '').replace(/\s+/g, ' '))}</div><div class="ticket-tags">${catTag(t)}${statusTag(t)}</div></li>`; }).join('')}</ul>
      ${owner() ? `<div class="danger-zone"><b>Delete this customer's data</b><p class="muted">Removes their emails, threads and saved photos from this app. Shopify, Reign and the inbox itself are not touched.</p><button class="btn red sm" id="delCustomer"><i data-lucide="trash-2"></i>Delete their data…</button></div>` : ''}`;
    $$('.thread-row', det).forEach((el) => (el.onclick = () => { custF.open = el.dataset.id; renderCustomers(); det.scrollTop = 0; }));
    if ($('#delCustomer')) $('#delCustomer').onclick = async () => {
      const typed = await modal({ title: `Delete everything for ${c.email}?`, body: 'This cannot be undone. Type DELETE to confirm.', icon: 'trash-2', tone: 'red', confirm: 'Delete their data', input: 'DELETE' });
      if (typed !== 'DELETE') return; B.admin({ action: 'delete_customer', store_id: S.store.id, customer_id: c.id }).then((r) => { toast(r.note || 'Deleted', '', 'trash-2'); S.selCustomer = null; return reload(); }).catch(fail);
    };
    icons();
  }

  // ---------------- Dashboard + Analytics: real numbers only ----------------
  if (window.Chart) { Chart.defaults.color = '#8a91a6'; Chart.defaults.borderColor = '#252a38'; Chart.defaults.font.family = 'Inter'; }
  const charts = {};
  function chart(id, cfg) { if (!window.Chart) return; if (charts[id]) charts[id].destroy(); charts[id] = new Chart(document.getElementById(id), cfg); }
  const baseOpts = { responsive: true, maintainAspectRatio: false, plugins: { legend: { labels: { usePointStyle: true, boxWidth: 8 } } } };
  const kpi = (l, v, i, c, sub = '') => `<div class="kpi" style="--c:${c}"><div class="kpi-top"><div class="kpi-icon"><i data-lucide="${i}"></i></div></div><div class="kpi-label">${l}</div><div class="kpi-value">${esc(v)}</div>${sub ? `<div class="kpi-sub">${esc(sub)}</div>` : ''}</div>`;
  const dayLabel = (d) => new Date(d + 'T12:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  function volumeChart(id) {
    const days = S.data?.days || [];
    chart(id, { type: 'bar', data: { labels: days.map((d) => dayLabel(d.day)), datasets: [
      { label: 'AI on its own', data: days.map((d) => d.automated), backgroundColor: '#22c55e', borderRadius: 6, stack: 's' }, { label: 'AI draft, approved', data: days.map((d) => d.approved), backgroundColor: '#3b82f6', borderRadius: 6, stack: 's' }, { label: 'Written or edited by you', data: days.map((d) => d.manual), backgroundColor: '#3a4155', borderRadius: 6, stack: 's' }] },
      options: { ...baseOpts, scales: { x: { stacked: true, grid: { display: false } }, y: { stacked: true, ticks: { precision: 0 } } } } });
  }
  function productBars(sel) {
    const top = S.data?.byProduct || [], max = top[0]?.emails || 1;
    $(sel).innerHTML = top.map((p) => `<div class="pbar"><div class="pbar-top"><span>${esc(p.product)}</span><b>${p.emails}</b></div><div class="pbar-track"><div class="pbar-fill" style="width:${Math.round(p.emails / max * 100)}%"></div></div></div>`).join('') || '<p class="muted">No emails about an order yet.</p>';
  }
  function renderDashboard() {
    const s = S.data?.stats || {}, n = needsCounts(), days = S.data?.days || [];
    const secs = Number(s.avg_response_sec || 0);
    $('#kpis').innerHTML = kpi('Emails today', s.emails_today ?? 0, 'mail', '#3b82f6') + kpi('Sent by AI on its own', s.ai_auto_today ?? 0, 'bot', '#22c55e') + kpi('AI drafts you approved', s.ai_approved_today ?? 0, 'check-check', '#06b6d4')
      + kpi('Written or edited by you', s.you_today ?? 0, 'pen-line', '#a855f7') + kpi('Waiting for you', n.urgent.length + n.drafts.length, 'clock', '#f59e0b') + kpi('Avg first reply', secs ? (secs < 120 ? secs + 's' : secs < 7200 ? Math.round(secs / 60) + 'm' : Math.round(secs / 3600) + 'h') : '—', 'zap', '#ef4444');
    const qu = S.data?.quality || {}, rated = (qu.csat_good_30d || 0) + (qu.csat_bad_30d || 0);
    if (S.store?.csat_on || rated) $('#kpis').innerHTML += kpi('Happy customers (30 days)', rated ? pct(qu.csat_good_30d, rated) : '—', 'smile', '#22c55e', rated ? `${rated} rating${rated === 1 ? '' : 's'}` : 'No ratings yet');
    const a = days.reduce((x, d) => x + d.automated + d.approved, 0), m = days.reduce((x, d) => x + d.manual, 0);
    $('#autoRate').textContent = pct(a, a + m); $('#autoRate').title = 'Share of replies that went out exactly as the AI wrote them';
    volumeChart('volumeChart');
    const bt = S.data?.byType || [];
    $('#categoryEmpty').innerHTML = bt.length ? '' : '<p class="muted">No emails yet.</p>'; $('#categoryChart').style.display = bt.length ? '' : 'none';
    if (bt.length) chart('categoryChart', { type: 'doughnut', data: { labels: bt.map((x) => catOf(x.category).name), datasets: [{ data: bt.map((x) => x.emails), backgroundColor: bt.map((x) => color(catOf(x.category).color)), borderWidth: 0 }] }, options: { ...baseOpts, cutout: '68%', plugins: { legend: { position: 'right', labels: { usePointStyle: true, boxWidth: 8, font: { size: 11 } } } } } });
    productBars('#productBars');
    const st = S.store || {}, replies = Number(s.replies_30d || 0);
    $('#savings').innerHTML = `<div class="saving-big">$${Math.round(Number(s.money_saved_30d || 0)).toLocaleString()}</div><p class="muted">Saved in the last 30 days</p>
      <div style="margin-top:12px"><div class="saving-row"><span>Replies sent (30 days)</span><b>${replies}</b></div><div class="saving-row"><span>× minutes a person takes per email</span><b>${esc(st.minutes_per_email ?? 4)} min</b></div><div class="saving-row"><span>= hours of work</span><b>${Number(s.hours_saved_30d || 0).toFixed(1)}h</b></div>
      <div class="saving-row"><span>× hourly rate</span><b>$${esc(st.rep_hourly_rate ?? 17)}/h</b></div><div class="saving-row"><span>− real AI cost (30 days)</span><b>$${Number(s.ai_cost_30d || 0).toFixed(2)}</b></div></div>`;
    renderFeed('#miniFeed', 7);
  }
  const okRetry = () => modal({ title: 'Send it again?', body: 'This asks Reign to do the same refund or cancel again. It is protected against running twice.', icon: 'refresh-cw', tone: 'red', confirm: 'Yes, send it again' });

  // ---------------- Refunds and cancels by day range ----------------
  const RANGES = [['today', 'Today'], ['yesterday', 'Yesterday'], ['week', 'Last 7 days'], ['month', 'Last 30 days'], ['all', 'All time']];
  let refundRange = 'today', refundSeq = 0; const reignCache = new Map();
  function rangeBounds(r) {          // your own calendar days
    const day = (back) => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - back); return d; };
    if (r === 'all') return [new Date(0), day(-1)];
    if (r === 'yesterday') return [day(1), day(0)];
    return [day(r === 'week' ? 6 : r === 'month' ? 29 : 0), day(-1)];
  }
  async function renderRefunds() {
    const box = $('#refundKpis'), seq = ++refundSeq, range = refundRange, store = S.store?.id;
    $('#refundRange').innerHTML = RANGES.map(([id, label]) => `<button class="btn sm ${id === range ? '' : 'ghost'}" data-range="${id}" aria-pressed="${id === range}">${label}</button>`).join('');
    $$('#refundRange [data-range]').forEach((b) => { b.onclick = () => { refundRange = b.dataset.range; renderRefunds(); }; });
    const key = store + range; let cached = reignCache.get(key);
    if (!cached || Date.now() - cached.at > 60000) { cached = { at: Date.now(), p: B.admin({ action: 'reign_totals', store_id: store, range }).catch((e) => ({ connected: true, error: e.message })) }; reignCache.set(key, cached); }
    let mine, reign;
    try { [mine, reign] = await Promise.all([B.actionTotals(store), cached.p]); } catch (e) { $('#refundNote').textContent = 'Could not load these numbers: ' + e.message; return; }
    if (seq !== refundSeq || store !== S.store?.id) return;       // a newer pick is already on its way
    const [from, to] = rangeBounds(range), inside = mine.filter((a) => a.at >= from && a.at < to);
    const refunds = inside.filter((a) => a.type !== 'cancel_vip'), cancels = inside.filter((a) => a.type === 'cancel_vip');
    const cents = refunds.reduce((n, a) => n + (a.cents || 0), 0), unknown = refunds.filter((a) => !a.cents).length;
    const totals = reign.connected && !reign.error;
    box.innerHTML = kpi('Refunded through emails', String(refunds.length), 'rotate-ccw', '#06b6d4', usd(cents) + (unknown ? ` · ${unknown} with no amount saved` : ''))
      + kpi('Cancelled through emails', String(cancels.length), 'crown', '#a855f7')
      + (totals ? kpi('All refunds in Reign', usd(reign.refundCents), 'badge-dollar-sign', '#f59e0b') + kpi('All cancels in Reign', String(reign.cancelled), 'user-x', '#ef4444') : '');
    $('#refundNote').textContent = !reign.connected ? 'Connect Reign on the Connect page to also see every refund and cancel in Reign.'
      : reign.error ? 'Reign did not answer: ' + reign.error : `Reign numbers count New York days${range === 'all' ? ', up to the last 12 months' : ''}.`;
    icons();
  }

  function renderAnalytics() {
    const s = S.data?.stats || {}, bt = (S.data?.byType || []).slice().sort((a, b) => b.emails - a.emails);
    const tot = bt.reduce((n, x) => n + x.emails, 0), ai = bt.reduce((n, x) => n + x.ai_auto + x.ai_approved, 0), you = bt.reduce((n, x) => n + x.you, 0);
    $('#kpis2').innerHTML = kpi('Replies sent (30 days)', s.replies_30d ?? 0, 'send', '#3b82f6') + kpi('Went out as the AI wrote it', pct(ai, ai + you), 'bot', '#22c55e', `${ai} of ${ai + you} replies`) + kpi('AI cost this month', '$' + Number(s.ai_cost_month || 0).toFixed(2), 'coins', '#f59e0b', `limit $${esc(S.store?.ai_monthly_limit_usd ?? 20)}`) + kpi('AI cost today', '$' + Number(s.ai_cost_today || 0).toFixed(2), 'coins', '#ef4444');
    const sec = (n) => (n ? (n < 120 ? n + 's' : n < 7200 ? Math.round(n / 60) + ' min' : Math.round(n / 3600) + ' h') : '—');
    $('#issueTable').innerHTML = bt.length ? `<div class="table-wrap"><table class="tbl"><thead><tr><th>Email type</th><th>Emails</th><th>Share</th><th>AI alone</th><th>Approved</th><th>By you</th><th>Skipped</th><th>Avg first reply</th></tr></thead><tbody>${bt.map((x) => { const c = catOf(x.category); return `<tr><td><span class="tag" style="color:${color(c.color)}"><i data-lucide="${icon(c.icon)}"></i>${esc(c.name)}</span></td><td><b>${x.emails}</b></td><td>${pct(x.emails, tot)}</td><td>${x.ai_auto}</td><td>${x.ai_approved}</td><td>${x.you}</td><td>${x.skipped}</td><td>${sec(x.avg_response_sec)}</td></tr>`; }).join('')}</tbody></table></div>` : '<div class="empty" style="padding:30px"><i data-lucide="bar-chart-3"></i><p>No emails in the last 30 days yet. Numbers appear here once real emails come in.</p></div>';
    volumeChart('dailyChart'); productBars('#productBars2');
    renderRefunds();
  }

  // ---------------- Setup: status, checklist, connect, health ----------------
  async function loadStatus(force) { if (S.status && !force) return S.status; S.status = await B.admin({ action: 'status', store_id: S.store.id }); return S.status; }
  function checks(st) {
    const h = st.health || {}, mail = st.connections || [], okMail = mail.filter((c) => c.status === 'active');
    const lastCheck = h.last_mail_check ? Date.now() - new Date(h.last_mail_check) : null;
    return [
      { ok: demo || !!S.me?.mfa_required, name: 'Login is on', text: demo || S.me?.mfa_required ? 'Nobody gets in without an invitation, a password and a second code.' : 'The second code is switched off in the database. Turn it back on before going live: see SETUP.md, "If something goes wrong".' },
      { ok: st.encryption_ready, name: 'Keys are stored encrypted', text: st.encryption_ready ? 'The key that locks your saved keys is in place.' : 'The key that locks saved keys is missing. Run 003_settings_in_database.sql in Supabase (SETUP.md, step 1).' },
      { ok: st.has.ai, name: 'AI', text: st.has.ai ? (st.has.ai_shared ? 'Using the shared Claude key.' : 'Claude key saved for this store.') : 'Add a Claude API key.', go: 'connect' },
      { ok: st.has.shopify, name: 'Shopify', text: st.has.shopify ? 'Connected: orders, tracking and address changes.' : 'Connect Shopify so orders can be looked up.', go: 'connect' },
      { ok: st.has.reign, warn: st.has.reign && st.has.reign_meta?.mode === 'test', name: 'Reign', text: st.has.reign ? (st.has.reign_meta?.mode === 'test' ? 'Connected with a SANDBOX key: refunds and cancels move no real money. Swap to a live key to go live.' : 'Connected: memberships, refunds and cancels.') : 'Connect Reign so refunds and cancels really happen.', go: 'connect' },
      { ok: okMail.length > 0, warn: !mail.length, skip: !mail.length, name: 'Email inbox', text: okMail.length ? `Connected: ${okMail.map((c) => c.email).join(', ')}.` : mail.length ? 'The inbox has a problem. Open Connect.' : 'No inbox connected. Paste mode works without one. Connect an inbox when you want emails read on their own.', go: 'connect' },
      { ok: !mail.length || (lastCheck !== null && lastCheck < 10 * 60000), skip: !mail.length, name: 'Email check is running', text: !mail.length ? 'Starts once an inbox is connected.' : lastCheck === null ? 'No check has run yet. Was the schedule set up? (SETUP.md, step 5)' : `Last check ${ago(h.last_mail_check)}.`, go: 'health' },
      { ok: !(h.stuck_jobs + h.unsure_sends + h.unsure_actions + h.mail_errors), name: 'Nothing stuck', text: h.stuck_jobs + h.unsure_sends + h.unsure_actions + h.mail_errors ? 'Something needs a look. Open Health.' : 'No stuck emails, unsure sends or unsure actions.', go: 'health' },
    ];
  }
  const toDo = (list) => list.filter((c) => (!c.ok || c.warn) && !c.skip).length;      // a sandbox key is not "ready to go live"
  async function renderChecklist() {
    const el = $('#checklist'); el.innerHTML = '<p class="muted">Checking…</p>';
    try {
      const st = await loadStatus(true), list = checks(st);
      // a green tick means it works now, not that it worked once: every connected service is asked
      const names = { shopify: 'Shopify', reign: 'Reign', ai: 'AI' };
      if (st.has.shopify || st.has.reign || st.has.ai) try { const t = await B.admin({ action: 'test', store_id: S.store.id, service: 'all' }); for (const x of t.results || []) { const c = list.find((y) => y.name === names[x.service]); if (c && c.ok && !x.ok) { c.ok = false; c.warn = false; c.text = x.detail; } } } catch { /* the saved state is still shown */ }
      const left = toDo(list);
      $('#navChecklist').hidden = !left; $('#navChecklist').textContent = left;
      el.innerHTML = `<div class="action-box ${left ? '' : 'done'}"><i data-lucide="${left ? 'construction' : 'rocket'}"></i><div><b>${left ? `${left} thing${left === 1 ? '' : 's'} left before going live` : (st.connections || []).length ? 'Everything is green.' : 'Ready for Paste an Email.'}</b>${left ? '' : (st.connections || []).length ? ' You can go live.' : ' No inbox is connected, so nothing is read or sent on its own.'}</div></div>`
        + list.map((c) => `<div class="check ${c.ok ? (c.warn ? 'warn' : 'ok') : c.skip || c.warn ? 'warn' : 'bad'}"><div class="check-ic"><i data-lucide="${c.ok && !c.warn ? 'check' : c.ok || c.skip || c.warn ? 'minus' : 'x'}"></i></div><div style="flex:1"><b>${c.name}</b><p class="muted">${esc(c.text)}</p></div>${!c.ok && c.go ? `<button class="btn sm" data-goto="${c.go}">Fix</button>` : ''}</div>`).join('');
    } catch (e) { el.innerHTML = `<p class="muted">${esc(e.message)}</p>`; }
    icons();
  }
  $('#checklistRefresh').onclick = renderChecklist;

  const PROVIDER = { imap: 'App password', google: 'Google sign-in', microsoft: 'Microsoft sign-in', atomic: 'Atomic (agents)' };
  async function renderConnect() {
    const el = $('#connectBody'); el.innerHTML = '<div class="card"><p class="muted">Loading…</p></div>';
    let st; try { st = await loadStatus(true); } catch (e) { el.innerHTML = `<div class="card"><p class="muted">${esc(e.message)}</p></div>`; return; }
    const can = owner(), back = new URLSearchParams(location.hash.split('?')[1] || '');
    const note = back.get('connected') ? `<div class="action-box done"><i data-lucide="check-circle-2"></i><div>${esc(back.get('connected'))}</div></div>` : back.get('error') ? `<div class="action-box"><i data-lucide="alert-triangle"></i><div>${esc(back.get('error'))}</div></div>` : '';
    if (back.get('connected') || back.get('error')) history.replaceState(null, '', location.pathname + '#connect');
    const conn = (c) => `<div class="act-row" data-conn="${esc(c.id)}"><div><b>${esc(c.email)}</b> <span class="tag ${c.status === 'active' ? 'green' : 'red'}">${c.status === 'active' ? 'Connected' : 'Problem'}</span> <span class="tag">${PROVIDER[c.provider] || esc(c.provider)}</span><p class="muted">${c.last_error ? esc(c.last_error) : c.last_ok_at ? 'Last read ' + ago(c.last_ok_at) : 'Not read yet'} · reads mail from ${esc(fmtDate(c.start_at))} on</p></div>
      <div class="row gap"><button class="btn ghost sm" data-c="test">Test</button>${can ? '<button class="btn ghost sm" data-c="older">Read older mail…</button><button class="btn red sm" data-c="off">Disconnect</button>' : ''}</div></div>`;
    const svc = (key, name, ic, c, ok, sub, extra = '') => `<div class="int"><div class="int-top"><div class="int-logo" style="background:color-mix(in srgb, ${c} 18%, transparent);color:${c}"><i data-lucide="${ic}"></i></div><div style="flex:1"><b>${name}</b></div><span class="tag ${ok ? 'green' : 'amber'}">${ok ? 'Connected' : 'Not connected'}</span></div><p class="muted">${sub}</p>${extra}<div class="row gap">${can ? `<button class="btn sm" data-svc="${key}"><i data-lucide="key-round"></i>${ok ? 'Change key' : 'Set up'}</button>` : ''}${ok ? `<button class="btn ghost sm" data-test="${key}">Test</button>` : ''}</div></div>`;
    el.innerHTML = `${note}<div class="card"><div class="card-head"><div><h3><i data-lucide="mail" class="ic"></i> Email inbox</h3><p class="muted">The app only reads mail that arrives after you connect. It never deletes, moves or marks anything as read.</p></div></div>
        ${(st.connections || []).map(conn).join('') || '<p class="muted">No inbox connected yet. Paste an Email works without one.</p>'}
        ${can ? `<div class="connect-btns"><button class="btn" data-oauth="google"><i data-lucide="mail"></i>Connect Gmail</button><button class="btn" data-oauth="microsoft"><i data-lucide="mail"></i>Connect Outlook</button><button class="btn ghost" data-imap="yahoo">Yahoo</button><button class="btn ghost" data-imap="aol">AOL</button><button class="btn ghost" data-imap="zoho">Zoho</button><button class="btn ghost" data-imap="gmail_app">Gmail with app password</button><button class="btn ghost" data-imap="other">Other</button></div>` : '<p class="muted">Only the store owner can connect an inbox.</p>'}
        <div class="action-box" style="margin-top:12px"><i data-lucide="info"></i><div><b>Atomic Mail (like support@presela.com):</b> Atomic does not offer a way to connect yet. Use <a class="link" data-goto="paste">Paste an Email</a> for that inbox. Nothing about that inbox is changed by this app.</div></div></div>
      <div class="int-grid" style="margin-top:14px">
        ${svc('ai', 'AI (Claude)', 'brain', '#a855f7', st.has.ai, st.has.ai_shared ? 'Using the shared key set in Supabase.' : 'Sorts emails and writes the drafts. Spending stops at your monthly limit.')}
        ${svc('shopify', 'Shopify', 'shopping-bag', '#22c55e', st.has.shopify, 'Order facts, tracking and address changes. Never used to give money back.')}
        ${svc('reign', 'Reign', 'crown', '#f59e0b', st.has.reign, 'Memberships and charges. Refunds and cancels, only when you click.', st.has.reign && st.has.reign_meta?.mode === 'test' ? '<p><span class="tag amber">SANDBOX key: no real money</span></p>' : '')}
      </div>`;
    icons();
    const refresh = () => renderConnect();
    $$('[data-oauth]', el).forEach((b) => (b.onclick = async () => { try { const r = await B.admin({ action: 'oauth_start', store_id: S.store.id, provider: b.dataset.oauth, return_to: location.origin + location.pathname }); if (/^https:\/\/(accounts\.google\.com|login\.microsoftonline\.com)\//.test(r.url)) location.href = r.url; } catch (e) { modal({ title: 'Sign-in is not set up yet', body: e.message, icon: 'plug-zap', tone: 'amber', confirm: 'OK', cancel: '' }); } }));
    $$('[data-imap]', el).forEach((b) => (b.onclick = async () => {
      const k = b.dataset.imap, pre = st.presets?.[k], other = k === 'other';
      const v = await formModal({ title: `Connect ${pre?.label || 'another inbox'}`, icon: 'mail', confirm: 'Test & connect', intro: 'Use an <b>app password</b>, not your normal password. The app password is stored encrypted and can be deleted at your email company at any time.',
        steps: other ? ['Ask your email company for the <b>IMAP</b> (incoming) and <b>SMTP</b> (outgoing) server names.', 'Make an app password there if they offer one.', 'Fill them in below.'] : [`${esc(pre?.help || '')}.`, 'Copy the app password it shows.', 'Paste it below.'],
        note: pre?.note ? esc(pre.note) : '', fields: [{ key: 'email', label: 'Email address of the inbox', plain: 'Email address', type: 'email', required: true }, { key: 'password', label: 'App password', plain: 'App password', type: 'password', required: true },
          ...(other ? [{ key: 'imapHost', label: 'Incoming server (IMAP)', plain: 'IMAP server', placeholder: 'imap.example.com', required: true }, { key: 'smtpHost', label: 'Outgoing server (SMTP)', plain: 'SMTP server', placeholder: 'smtp.example.com', required: true, help: 'Sending uses port 465.' }] : [])] });
      if (!v) return; toast('Testing the inbox…', '', 'loader');
      B.admin({ action: 'connect_imap', store_id: S.store.id, provider: k, email: v.email, password: v.password, custom: other ? { imapHost: v.imapHost, smtpHost: v.smtpHost } : {} }).then((r) => { toast(r.detail || 'Connected', '', 'check-circle'); refresh(); }).catch((e) => modal({ title: 'Not connected', body: e.message, icon: 'plug-zap', tone: 'red', confirm: 'OK', cancel: '' }));
    }));
    $$('[data-conn] [data-c]', el).forEach((b) => (b.onclick = async () => {
      const id = b.closest('[data-conn]').dataset.conn;
      if (b.dataset.c === 'test') { b.disabled = true; return B.admin({ action: 'test', store_id: S.store.id, connection_id: id }).then((r) => { const x = r.results[0]; toast(x.detail, x.ok ? '' : 'red', x.ok ? 'check-circle' : 'plug-zap'); refresh(); }).catch(fail); }
      if (b.dataset.c === 'off') { if (!(await modal({ title: 'Disconnect this inbox?', body: 'The saved sign-in is deleted and reading stops. Nothing in the inbox is changed.', icon: 'unplug', tone: 'red', confirm: 'Disconnect' }))) return; return B.admin({ action: 'disconnect_mail', store_id: S.store.id, connection_id: id }).then(refresh).catch(fail); }
      const d = await modal({ title: 'Read older mail', body: 'Pick a start date (up to 60 days back). Emails from then on get drafts. Nothing is sent by this.', icon: 'history', confirm: 'Read from this date', input: 'YYYY-MM-DD', inputType: 'date' });
      if (d) B.admin({ action: 'set_mail_start', store_id: S.store.id, connection_id: id, start_at: new Date(d + 'T00:00').toISOString() }).then(() => { toast('Will read from ' + d, '', 'history'); refresh(); }).catch(fail);
    }));
    const FORMS = {
      ai: { title: 'Connect the AI', icon: 'brain', steps: ['Open <b>console.anthropic.com</b> and log in.', 'Go to <b>API keys</b> → <b>Create key</b>. Set a low monthly spend limit there too.', 'Copy the key and paste it below.'], fields: [{ key: 'key', label: 'Claude API key', plain: 'The key', type: 'password', required: true, saved: st.has.ai && !st.has.ai_shared }] },
      reign: { title: 'Connect Reign', icon: 'crown', steps: ['In Reign open <b>Developers → API Keys → Create key</b>.', 'Tick only <b>read</b>. Then this app can never refund or cancel. (Tick <b>refunds</b> and <b>subscriptions</b> too only if you want buttons for that here.) Do not tick write.', 'The key is shown once. Paste it below right away.'], note: 'A key that starts with <code>reign_test_</code> is a sandbox key: nothing real is touched. Use that one first.', fields: [{ key: 'key', label: 'Reign API key', plain: 'The key', type: 'password', required: true, saved: st.has.reign }] },
      shopify: { title: 'Connect Shopify', icon: 'shopping-bag', steps: ['In Shopify admin open <b>Settings → Apps → Develop apps → Build apps in Dev Dashboard</b>. There: <b>Apps → Create app → Start from Dev Dashboard</b>. Name it Support AI.', 'Open <b>Versions</b>. Under Scopes pick <b>read_orders, write_orders, read_customers</b> (add <b>read_all_orders</b> to see orders older than 60 days). Click <b>Release</b>.', 'On the app\'s page click <b>Install app</b> and pick this store.', 'Open <b>Settings</b> and copy the <b>Client ID</b> and <b>Client secret</b>.'],
        fields: [{ key: 'shopify_domain', label: 'Store address', plain: 'Store address', placeholder: 'your-store.myshopify.com', value: S.store.shopify_domain || '', required: true, help: 'The .myshopify.com address (Settings → Domains), not the public website.' }, { key: 'client_id', label: 'Client ID', type: 'password', saved: st.has.shopify, optional: true }, { key: 'client_secret', label: 'Client secret', type: 'password', saved: st.has.shopify, optional: true }, { key: 'admin_token', label: 'Or: Admin API token (older apps, starts shpat_)', type: 'password', optional: true }] },
    };
    $$('[data-svc]', el).forEach((b) => (b.onclick = async () => {
      const k = b.dataset.svc, f = FORMS[k]; const v = await formModal({ ...f, confirm: 'Test & save', intro: 'The key is tested first and only saved if it works. It is stored encrypted and never shown again.' }); if (!v) return;
      try {
        const r = await B.admin({ action: 'save_keys', store_id: S.store.id, service: k, secrets: v }); if (r.store) Object.assign(S.store, r.store); toast((r.detail || 'Saved') + (r.retried ? ` ${r.retried} stuck email${r.retried === 1 ? ' is' : 's are'} being tried again.` : ''), '', 'check-circle'); refresh();
      } catch (e) { modal({ title: 'Not saved', body: e.message, icon: 'plug-zap', tone: 'red', confirm: 'OK', cancel: '' }); }
    }));
    $$('[data-test]', el).forEach((b) => (b.onclick = () => { b.disabled = true; B.admin({ action: 'test', store_id: S.store.id, service: b.dataset.test }).then((r) => { const x = r.results[0]; toast(x.detail, x.ok ? '' : 'red', x.ok ? 'check-circle' : 'plug-zap'); }).catch(fail).finally(() => (b.disabled = false)); }));
  }

  async function renderHealth() {
    const el = $('#healthBody'); el.innerHTML = '<div class="card"><p class="muted">Loading…</p></div>';
    let st, errs = []; try { st = await loadStatus(true); errs = await B.events(S.store.id, 'error'); } catch (e) { el.innerHTML = `<div class="card"><p class="muted">${esc(e.message)}</p></div>`; return; }
    const h = st.health || {}, s = S.data?.stats || {}, lim = Number(S.store.ai_monthly_limit_usd || 0), month = Number(s.ai_cost_month || 0);
    el.innerHTML = `<div class="kpis">${kpi('Last email check', h.last_mail_check ? ago(h.last_mail_check) : 'never', 'refresh-cw', h.last_mail_check && Date.now() - new Date(h.last_mail_check) < 600000 ? '#22c55e' : '#f59e0b')}${kpi('Stuck emails', h.stuck_jobs ?? 0, 'alert-triangle', h.stuck_jobs ? '#ef4444' : '#22c55e')}${kpi('Waiting (paused, key, limit)', h.waiting_jobs ?? 0, 'hourglass', h.waiting_jobs ? '#f59e0b' : '#22c55e')}
      ${kpi('Not-sure sends', h.unsure_sends ?? 0, 'circle-help', h.unsure_sends ? '#ef4444' : '#22c55e')}${kpi('Not-sure actions', h.unsure_actions ?? 0, 'circle-help', h.unsure_actions ? '#ef4444' : '#22c55e')}${kpi('AI cost today', '$' + Number(s.ai_cost_today || 0).toFixed(2), 'coins', '#3b82f6', `$${month.toFixed(2)} of $${lim} this month`)}</div>
      <div class="grid-2"><div class="card"><div class="card-head"><div><h3>Inboxes</h3></div><button class="btn sm" id="checkNow"><i data-lucide="refresh-cw"></i>Check now</button></div>${(st.connections || []).map((c) => `<div class="act-row"><div><b>${esc(c.email)}</b> <span class="tag ${c.status === 'active' ? 'green' : 'red'}">${c.status === 'active' ? 'OK' : 'Problem'}</span><p class="muted">${c.last_error ? esc(c.last_error) : 'Last read ' + (c.last_ok_at ? ago(c.last_ok_at) : 'never')}</p></div></div>`).join('') || '<p class="muted">No inbox connected. Paste mode needs none.</p>'}</div>
      <div class="card"><div class="card-head"><div><h3>Problems in the last days</h3></div></div><ul class="feed compact">${errs.map((f) => `<li class="feed-item"><div class="feed-icon t-escalated"><i data-lucide="alert-triangle"></i></div><div class="feed-body"><div class="feed-title">${esc(f.title)}</div><div class="feed-sub">${esc(f.sub || '')}</div></div><div class="feed-time">${ago(f.created_at)}</div></li>`).join('') || '<li class="muted" style="padding:10px">No problems recorded.</li>'}</ul></div></div>`;
    $('#checkNow').onclick = () => { const b = $('#checkNow'); b.disabled = true; B.checkNow(S.store.id).then((r) => { const n = (r.inboxes || []).reduce((a, i) => a + (i.saved || 0), 0); toast(`Checked. ${n} new email${n === 1 ? '' : 's'}, ${r.jobs?.done ?? 0} drafted.`, '', 'inbox'); return reload(true).then(renderHealth); }).catch(fail).finally(() => (b.disabled = false)); };
    icons();
  }

  // ---------------- Playbook + Auto-send ----------------
  function renderLessons() {
    const list = S.data?.lessons || [];
    $('#addLesson').hidden = !owner();
    $('#lessonList').innerHTML = list.map((l) => `<div class="act-row"><div style="min-width:0"><b>${esc(l.text)}</b><p class="muted">${l.category ? `For: ${esc(catOf(l.category).name)}` : 'For every email'}</p></div>${owner() ? `<button class="btn red sm" data-dellesson="${esc(l.id)}" aria-label="Delete this rule"><i data-lucide="trash-2"></i></button>` : ''}</div>`).join('') || '<p class="muted">Nothing yet. Press "Tell the AI" on any draft, or add a rule here.</p>';
    $$('[data-dellesson]').forEach((b) => (b.onclick = async () => { if (!(await modal({ title: 'Delete this rule?', body: 'The AI stops following it on new emails.', icon: 'trash-2', tone: 'red', confirm: 'Delete' }))) return; B.admin({ action: 'delete_lesson', store_id: S.store.id, lesson_id: b.dataset.dellesson }).then(() => reload(true)).then(renderLessons).catch(fail); }));
    icons();
  }
  $('#addLesson').onclick = async () => {
    const v = await formModal({ title: 'Tell the AI something', icon: 'message-square-plus', confirm: 'Save', fields: [{ key: 'text', label: 'What should it always do, or never do?', plain: 'A rule', type: 'textarea', rows: 4, required: true, placeholder: 'e.g. If the order already shipped, we do not refund it. Still cancel their VIP.' }, { key: 'category', label: 'Use this for', type: 'select', value: '', options: [['', 'Every email'], ...S.cats.map((c) => [c.id, c.name])] }] });
    if (!v) return; B.admin({ action: 'add_lesson', store_id: S.store.id, ...v }).then(() => reload(true)).then(() => { toast('Saved. New drafts follow it from now on.', '', 'save'); renderLessons(); }).catch(fail);
  };
  function renderSpots() {
    const el = $('#spotCard'), q = S.data?.quality || {}, open = (S.data?.spots || []).filter((c) => !c.verdict);
    const rows = open.map((c) => { const t = S.tickets.find((x) => x.id === c.ticket_id), i = t ? t.thread.findIndex((m) => m.id === c.message_id) : -1; if (i < 0) return ''; const ask = t.thread.slice(0, i).reverse().find((m) => m.from === 'customer');
      return `<div class="spot" data-spot="${esc(c.id)}"><div class="muted">${esc(t.customer.name)} · ${esc(catOf(t.category).name)}${t.thread[i].by === 'ai' ? ' · sent by the AI on its own' : ''}</div><div class="msg"><p class="clamp">${esc(ask?.text || '')}</p></div><div class="msg us"><p>${esc(t.thread[i].text)}</p></div>${owner() ? '<div class="approval-actions"><button class="btn green sm" data-v="good"><i data-lucide="thumbs-up"></i>Good</button><button class="btn red sm" data-v="bad"><i data-lucide="thumbs-down"></i>Not good</button></div>' : ''}</div>`; }).join('');
    const done = (q.spot_good_30d || 0) + (q.spot_bad_30d || 0);
    el.innerHTML = `<div class="card" style="margin-bottom:14px"><div class="card-head"><div><h3>Weekly check</h3><p class="muted">Once a week, up to 5 sent replies are picked at random for you to look at. One bad reply switches auto-send off for that type.</p></div>${done ? `<span class="tag">${q.spot_good_30d} of ${done} good (30 days)</span>` : ''}</div>${rows || '<p class="muted">Nothing to check right now.</p>'}</div>`;
    $$('[data-v]', el).forEach((b) => (b.onclick = async () => {
      let note = ''; if (b.dataset.v === 'bad') { const v = await formModal({ title: 'What was wrong?', icon: 'thumbs-down', tone: 'red', confirm: 'Save', intro: 'The AI remembers this for the same type of email.', fields: [{ key: 'note', label: 'What should it do next time?', type: 'textarea', rows: 3, optional: true }] }); if (!v) return; note = v.note; }
      b.disabled = true; B.admin({ action: 'spot_check', store_id: S.store.id, check_id: b.closest('[data-spot]').dataset.spot, verdict: b.dataset.v, note }).then(async (r) => { toast(r.stopped ? `Saved. Auto-send is off for "${r.stopped}".` : 'Saved', '', 'check'); await reload(true); S.cats = S.data.playbook || S.cats; renderAutomations(); }).catch(fail).finally(() => (b.disabled = false));
    }));
  }
  function renderPlaybook() {
    renderLessons();
    $('#playbookList').innerHTML = S.cats.map((c) => `<div class="rule" data-id="${esc(c.id)}">
      <div><div class="rule-name"><span class="auto-icon" style="color:${color(c.color)}"><i data-lucide="${icon(c.icon)}"></i></span><input type="text" class="f-name" value="${esc(c.name)}" ${owner() ? '' : 'disabled'}></div>
        <p class="muted" style="margin-top:10px">${S.tickets.filter((t) => t.category === c.id).length} loaded thread(s) of this type</p>
        ${owner() ? `<div class="row gap" style="flex-wrap:wrap;margin-top:10px"><button class="btn sm" data-p="save"><i data-lucide="save"></i>Save</button><button class="btn ghost sm" data-p="test"><i data-lucide="flask-conical"></i>Test on an old email</button><button class="btn ghost sm" data-p="undo"><i data-lucide="undo-2"></i>Undo last change</button>${c.custom ? '<button class="btn red sm" data-p="del"><i data-lucide="trash-2"></i></button>' : ''}</div>` : ''}</div>
      <div><label>Rule</label><textarea rows="6" class="f-rule" ${owner() ? '' : 'disabled'}>${esc(c.rule)}</textarea></div>
      <div><label>Example reply</label><textarea rows="6" class="f-ex" ${owner() ? '' : 'disabled'}>${esc(c.example)}</textarea></div></div>`).join('') || '<div class="empty" style="padding:30px"><i data-lucide="book-open"></i><p>No email types yet.</p></div>';
    $$('#playbookList .rule').forEach((r) => $$('[data-p]', r).forEach((b) => (b.onclick = async () => {
      const c = catOf(r.dataset.id), item = { id: c.id, name: $('.f-name', r).value, rule: $('.f-rule', r).value, example: $('.f-ex', r).value };
      try {
        if (b.dataset.p === 'save') { const x = await B.admin({ action: 'save_playbook', store_id: S.store.id, item }); Object.assign(c, x.item); toast('Saved. New emails use this rule from now on.', '', 'save'); }
        if (b.dataset.p === 'undo') { const x = await B.admin({ action: 'undo_playbook', store_id: S.store.id, playbook_id: c.id }); if (x.item) Object.assign(c, x.item); toast('Last change undone', '', 'undo-2'); renderPlaybook(); }
        if (b.dataset.p === 'del') { if (!(await modal({ title: `Delete "${c.name}"?`, icon: 'trash-2', tone: 'red', confirm: 'Delete' }))) return; await B.admin({ action: 'delete_playbook', store_id: S.store.id, playbook_id: c.id }); S.cats = S.cats.filter((x) => x.id !== c.id); renderPlaybook(); }
        if (b.dataset.p === 'test') {
          const old = S.tickets.filter((t) => t.status !== 'skipped' && t.thread.some((m) => m.from === 'customer')); if (!old.length) return toast('There is no old email to test on yet.', '', 'info');
          const pick = old.find((t) => t.category === c.id) || old[0];
          b.disabled = true; toast('Writing a test draft…', '', 'loader');
          const x = await B.admin({ action: 'test_rule', store_id: S.store.id, ticket_id: pick.id, item }).finally(() => (b.disabled = false));
          await modal({ title: 'Test draft (nothing was saved or sent)', icon: 'flask-conical', confirm: 'OK', cancel: '', wide: true, html: `<p class="muted">Tested on: <b>${esc(pick.customer.name)}</b> · ${esc(pick.subject)}<br>Sorted as: <b>${esc(catOf(x.category).name)}</b></p><div class="msg"><p>${esc(lastIn(pick)?.text || '')}</p></div>${flagList(x.flags)}<pre class="draft-preview">${esc(x.draft)}</pre>` });
        }
      } catch (e) { fail(e); }
    })));
    icons();
  }
  $('#addRule').onclick = async () => {
    if (!owner()) return toast('Only the store owner can add email types.', 'red');
    const v = await formModal({ title: 'New email type', icon: 'tag', confirm: 'Add type', intro: 'The AI starts sorting emails into this type. It starts on Draft.', fields: [{ key: 'name', label: 'Name', plain: 'A name', placeholder: 'e.g. Wholesale question', required: true }, { key: 'rule', label: 'Rule', type: 'textarea', placeholder: 'What should the reply say or never say?' }, { key: 'example', label: 'Example reply', type: 'textarea', rows: 5, placeholder: 'Hi {first_name},\n\n…' }] });
    if (!v) return; B.admin({ action: 'save_playbook', store_id: S.store.id, item: v }).then((x) => { S.cats.push(x.item); toast('Email type added and saved', '', 'tag'); renderPlaybook(); }).catch(fail);
  };
  const NEVER = ['refund', 'multi_refund', 'cancel_vip', 'unknown_charge', 'never_signed_up', 'chargeback'];
  function renderAutomations() {
    renderSpots();
    const rd = Object.fromEntries((S.data?.readiness || []).map((r) => [r.category, r]));
    $('#autoList').innerHTML = `<div class="action-box" style="margin-bottom:6px"><i data-lucide="shield-check"></i><div>Auto-send unlocks for one email type after <b>50 approved drafts</b> with at least <b>92% sent unchanged</b>, and even then only when you switch it on. Refunds, cancels, charge questions and chargebacks can <b>never</b> send on their own. Daily cap: ${esc(S.store?.auto_daily_cap ?? 50)} emails.</div></div>`
      + S.cats.map((c) => { const never = NEVER.includes(c.id) || !!c.action_type, r = rd[c.id] || { reviewed: 0, unchanged: 0 }, ready = r.reviewed >= 50 && r.unchanged / r.reviewed >= 0.92;
        return `<div class="auto-row"><div class="auto-icon" style="color:${color(c.color)}"><i data-lucide="${icon(c.icon)}"></i></div><div class="auto-meta"><b>${esc(c.name)}</b><p class="muted">${never ? '<i data-lucide="lock" class="ic"></i> Always needs you. Can never send on its own.' : `${r.reviewed} of 50 drafts reviewed · ${pct(r.unchanged, r.reviewed)} sent unchanged ${ready ? '· <span style="color:var(--green)">ready</span>' : ''}`}</p></div>
          <div class="seg" data-id="${esc(c.id)}">${[['auto', 'Auto-send'], ['draft', 'Draft'], ['human', 'Always me']].map(([m, l]) => `<button data-m="${m}" class="${c.mode === m ? 'active' : ''}" ${m === 'auto' && (never || !ready) && c.mode !== 'auto' ? 'data-locked="1"' : ''}>${m === 'auto' && (never || !ready) && c.mode !== 'auto' ? '<i data-lucide="lock" class="ic"></i>' : ''}${l}</button>`).join('')}</div></div>`; }).join('');
    $$('#autoList .seg button').forEach((b) => (b.onclick = async () => {
      const c = catOf(b.closest('.seg').dataset.id); if (!owner()) return toast('Only the store owner can change this.', 'red');
      if (b.dataset.m === 'auto' && c.mode !== 'auto' && !b.dataset.locked && !(await modal({ title: `Let "${c.name}" send on its own?`, body: 'Replies of this type go out without you, when the draft passes every check. You can switch it back at any time, and Pause AI stops everything.', icon: 'workflow', tone: 'amber', confirm: 'Turn on auto-send' }))) return;
      B.admin({ action: 'save_playbook', store_id: S.store.id, item: { id: c.id, mode: b.dataset.m } }).then((x) => { Object.assign(c, x.item); toast(`${c.name}: ${b.textContent.trim()}`, '', 'workflow'); renderAutomations(); }).catch((e) => modal({ title: 'Not switched on', body: e.message, icon: 'lock', tone: 'amber', confirm: 'OK', cancel: '' }));
    }));
    icons();
  }

  // ---------------- Settings (and people) ----------------
  async function renderSettings() {
    const st = S.store, el = $('#settingsBody'), can = owner();
    const f = [['rep_hourly_rate', 'Hourly rate of a support rep ($)', 'Money saved = hours saved × this rate − real AI cost.', 'number'], ['minutes_per_email', 'Minutes a person takes per email', 'Used for hours saved.', 'number'],
      ['ai_monthly_limit_usd', 'Monthly AI limit ($)', 'When reached, drafting stops. Emails keep being saved and wait.', 'number'], ['auto_daily_cap', 'Most auto-sent emails per day', 'A safety cap for auto-send.', 'number'], ['thread_daily_cap', 'Most auto replies per thread per day', 'Stops reply loops.', 'number'],
      ['retention_days', 'Delete handled emails after (days)', 'Leave blank to keep them. Minimum 7.', 'number'], ['membership_name', 'What the membership is called', 'Used when explaining a charge.', 'text'], ['signature', 'Email signature', 'How replies are signed.', 'text'], ['tone', 'Reply tone', 'How the AI should sound.', 'select'], ['timezone', 'Your time zone', 'Decides when "today" starts in the numbers.', 'zone'],
      ['csat_on', 'Ask customers to rate replies', 'Adds one line with a "rate this reply" link under every reply. The link opens a small page on your app\'s address.', 'yesno'],
      ['alert_topic', 'Phone alerts: your private topic', 'Install the free "ntfy" app, subscribe to a hard-to-guess topic name (12+ letters and numbers), and type the same name here. Alerts never contain customer details.', 'text']];
    el.innerHTML = `<div class="card"><div class="card-head"><h3>Limits and wording</h3>${can ? '' : '<span class="tag">Only the owner can change these</span>'}</div><div class="settings">${f.map(([k, l, p, type]) => `<div class="setting"><label>${l}</label><p>${p}</p>${type === 'yesno' ? `<select data-k="${k}" data-bool="1" ${can ? '' : 'disabled'}><option value="" ${st[k] ? '' : 'selected'}>Off</option><option value="1" ${st[k] ? 'selected' : ''}>On</option></select>` : type === 'zone' ? `<select data-k="${k}" ${can ? '' : 'disabled'}>${[...new Set([st[k] || 'America/Los_Angeles', 'America/New_York', 'America/Chicago', 'America/Denver', 'America/Phoenix', 'America/Los_Angeles', 'America/Anchorage', 'Pacific/Honolulu', 'Europe/London', 'Europe/Berlin', 'Australia/Sydney'])].map((o) => `<option value="${esc(o)}" ${st[k] === o ? 'selected' : ''}>${esc(o.replace(/_/g, ' '))}</option>`).join('')}</select>` : type === 'select' ? `<select data-k="${k}" ${can ? '' : 'disabled'}>${['Friendly & short', 'Professional', 'Warm & detailed'].map((o) => `<option ${st[k] === o ? 'selected' : ''}>${o}</option>`).join('')}</select>` : `<input type="${type}" data-k="${k}" value="${esc(st[k] ?? '')}" ${can ? '' : 'disabled'} ${type === 'number' ? 'min="0" step="any"' : ''}>`}${k === 'alert_topic' && can ? ' <button class="btn ghost sm" id="testAlert" style="margin-top:6px">Send a test alert</button>' : ''}</div>`).join('')}</div></div>
      <div class="card" style="margin-top:14px"><div class="card-head"><div><h3><i data-lucide="users" class="ic"></i> People</h3><p class="muted">Invite only. Helpers can answer emails. Only owners can refund, cancel, change keys or invite.</p></div>${can ? '<button class="btn sm" id="inviteBtn"><i data-lucide="user-plus"></i>Invite</button>' : ''}</div><div id="people"><p class="muted">Loading…</p></div></div>`;
    $$('#settingsBody [data-k]').forEach((i) => (i.onchange = () => { const v = i.dataset.bool ? !!i.value : i.type === 'number' ? (i.value === '' ? null : +i.value) : i.value; B.admin({ action: 'save_settings', store_id: st.id, settings: { [i.dataset.k]: v } }).then((r) => { Object.assign(st, r.store); toast('Saved', '', 'save'); }).catch((e) => { fail(e); i.value = i.dataset.bool ? (st[i.dataset.k] ? '1' : '') : st[i.dataset.k] ?? ''; }); }));
    if ($('#testAlert')) $('#testAlert').onclick = () => B.admin({ action: 'test_alert', store_id: st.id }).then(() => toast('Test alert sent. Check your phone.', '', 'bell-ring')).catch(fail);
    if ($('#inviteBtn')) $('#inviteBtn').onclick = async () => { const v = await formModal({ title: 'Invite someone', icon: 'user-plus', confirm: 'Send invitation', fields: [{ key: 'email', label: 'Their email address', plain: 'An email address', type: 'email', required: true }, { key: 'role', label: 'What they can do', type: 'select', value: 'agent', options: [['agent', 'Helper: read and answer emails'], ['owner', 'Owner: everything, including refunds and keys']] }] }); if (v) B.admin({ action: 'invite', store_id: st.id, ...v }).then((r) => { toast(r.note, '', 'user-plus'); renderSettings(); }).catch(fail); };
    icons();
    try {
      const s = await loadStatus(true);
      $('#people').innerHTML = (s.people || []).map((p) => `<div class="act-row"><div><b>${esc(p.email)}</b> <span class="tag ${p.role === 'owner' ? 'amber' : ''}">${p.role === 'owner' ? 'Owner' : 'Helper'}</span></div>${can && p.email !== S.me?.email ? `<button class="btn red sm" data-remove="${esc(p.user_id)}">Remove</button>` : ''}</div>`).join('') + (s.invites || []).map((i) => `<div class="act-row"><div><b>${esc(i.email)}</b> <span class="tag blue">Invited, not joined yet</span></div><button class="btn ghost sm" data-uninvite="${esc(i.id)}">Cancel invite</button></div>`).join('') || '<p class="muted">Only the owner can see who has access.</p>';
      $$('[data-remove]').forEach((b) => (b.onclick = async () => { if (await modal({ title: 'Remove this person?', body: 'They lose access to this store right away.', icon: 'user-x', tone: 'red', confirm: 'Remove' })) B.admin({ action: 'remove_member', store_id: st.id, user_id: b.dataset.remove }).then(renderSettings).catch(fail); }));
      $$('[data-uninvite]').forEach((b) => (b.onclick = () => B.admin({ action: 'cancel_invite', store_id: st.id, invite_id: b.dataset.uninvite }).then(renderSettings).catch(fail)));
    } catch (e) { $('#people').innerHTML = `<p class="muted">${esc(e.message)}</p>`; }
  }

  // ---------------- Store switcher ----------------
  function renderSwitcher() {
    const el = $('#storeSwitch'), c = S.store;
    if (!c) { el.innerHTML = `<button class="brand store-btn" id="storeBtn"><div class="brand-logo"><i data-lucide="plus"></i></div><div class="store-txt"><div class="brand-name">Add your store</div><div class="brand-sub">Support AI</div></div></button>`; $('#storeBtn').onclick = addStore; return icons(); }
    const col = color(c.color);
    el.innerHTML = `<button class="brand store-btn" id="storeBtn" aria-haspopup="true"><div class="brand-logo" style="background:linear-gradient(135deg, ${col}, color-mix(in srgb, ${col} 55%, #a855f7))"><svg class="bot" viewBox="0 0 64 64" aria-hidden="true"><path d="M32 7v12" stroke="#fff" stroke-width="6" stroke-linecap="round"/><circle cx="32" cy="9" r="5.5" fill="#fff"/><rect x="2" y="30" width="8" height="18" rx="4" fill="#fff"/><rect x="54" y="30" width="8" height="18" rx="4" fill="#fff"/><path fill="#fff" fill-rule="evenodd" d="M21 18h22a12 12 0 0 1 12 12v17a12 12 0 0 1-12 12H21A12 12 0 0 1 9 47V30a12 12 0 0 1 12-12zm2.500 13.500a4.500 4.500 0 0 0-4.500 4.500v5a4.500 4.500 0 0 0 9 0v-5a4.500 4.500 0 0 0-4.500-4.500zm17 0a4.500 4.500 0 0 0-4.500 4.500v5a4.500 4.500 0 0 0 9 0v-5a4.500 4.500 0 0 0-4.500-4.500z"/></svg></div><div class="store-txt"><div class="brand-name">${esc(c.name)}</div><div class="brand-sub">Support AI</div></div><i data-lucide="chevrons-up-down" class="store-chev"></i></button>
      <div class="store-menu" id="storeMenu" hidden>${S.stores.map((s) => `<button class="store-opt ${s.id === c.id ? 'on' : ''}" data-id="${esc(s.id)}"><span class="sdot" style="background:${color(s.color)}"></span><span>${esc(s.name)}<small>${esc(s.support_email)}</small></span>${s.id === c.id ? '<i data-lucide="check"></i>' : ''}</button>`).join('')}
        ${S.me?.can_create_store ? '<div class="store-sep"></div><button class="store-opt" data-add><i data-lucide="plus-circle"></i><span>Add a store</span></button>' : ''}</div>`;
    const menu = $('#storeMenu');
    $('#storeBtn').onclick = (e) => { e.stopPropagation(); menu.hidden = !menu.hidden; };
    $$('[data-id]', menu).forEach((b) => (b.onclick = () => { menu.hidden = true; if (b.dataset.id === S.store.id) return; S.store = S.stores.find((s) => s.id === b.dataset.id); ls.set('store', S.store.id); renderSwitcher(); loadStore(); }));
    if ($('[data-add]', menu)) $('[data-add]', menu).onclick = () => { menu.hidden = true; addStore(); };
    icons();
  }
  document.addEventListener('click', (e) => { const m = $('#storeMenu'); if (m && !m.hidden && !e.target.closest('#storeSwitch')) m.hidden = true; });
  async function addStore() {
    if (demo) return toast('Adding a store needs the real app, not the demo.', '', 'info');
    const v = await formModal({ title: 'Add a store', icon: 'store', confirm: 'Create store', intro: 'Each store gets its own inbox, orders, playbook, keys and numbers. People invited to one store cannot see another.', fields: [{ key: 'name', label: 'Store name', plain: 'A name', required: true }, { key: 'support_email', label: 'Support email', plain: 'A support email', type: 'email', required: true, help: 'Shown as the sender name. Connecting the inbox is a separate step.' }] });
    if (!v) return;
    try { const r = await B.admin({ action: 'save_store', store: v }); S.me = await B.whoami(); S.stores = await B.stores(); S.store = S.stores.find((s) => s.id === r.store.id) || r.store; ls.set('store', S.store.id); renderSwitcher(); await loadStore(); go('checklist'); toast(`${v.name} created. Follow the checklist to connect it.`, '', 'store'); } catch (e) { fail(e); }
  }

  // ---------------- Render ----------------
  function render() {
    updateBadges(); S.shown = listSig();
    if (!S.store) { $$('.view.active').forEach((v) => v.classList.remove('active')); $('#view-needs').classList.add('active'); $('#needsList').innerHTML = `<div class="empty" style="padding:50px"><i data-lucide="store"></i><p><b>No store yet.</b></p><p class="muted">Add your first store to begin.</p><button class="btn" id="firstStore" style="margin-top:10px">Add a store</button></div>`; $('#approveAll').hidden = true; $('#firstStore').onclick = addStore; return icons(); }
    ({ needs: renderNeeds, paste: () => {}, inbox: renderInbox, live: () => renderFeed('#liveFeed'), customers: renderCustomers, dashboard: renderDashboard, analytics: renderAnalytics, checklist: renderChecklist, connect: renderConnect, playbook: renderPlaybook, automations: renderAutomations, health: renderHealth, settings: renderSettings }[S.view] || renderNeeds)();
    icons();
  }
  window.App.go = go; window.App.render = render; window.App.reload = reload;

  // ---------------- Start ----------------
  async function start(me) {
    S.me = me || (await B.whoami());
    S.stores = await B.stores();
    S.store = S.stores.find((s) => s.id === ls.get('store', null)) || S.stores[0] || null;
    $('#app').hidden = false; $('#demoBar').hidden = !demo; document.body.classList.toggle('is-demo', demo);
    $('#signOut').hidden = demo; $('#signOut').onclick = () => window.Auth.signOut().then(() => location.reload());
    renderSwitcher();
    const first = (location.hash.match(/^#([a-z]+)/) || [])[1] || recall('psa_view'), was = recall('psa_sel');
    await loadStore(); S.sel = S.tickets.some((t) => t.id === was) ? was : null; go(TITLES[first] ? first : 'needs');
    if (!demo) loadStatus().then((st) => { const left = toDo(checks(st)); $('#navChecklist').hidden = !left; $('#navChecklist').textContent = left; }).catch(() => {});
  }
  $('#exitDemo').onclick = () => { sessionStorage.removeItem('psa_demo'); location.reload(); };
  icons();
  if (demo) { if (!window.LiveBackend.enabled) $('#exitDemo').hidden = true; start().catch((e) => { console.error(e); fail(e); }); }
  else { window.Auth.init((me) => start(me).catch((e) => { console.error(e); fail(e); })); window.Auth.ensure(); }
})();
