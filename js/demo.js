// The DEMO backend. Same functions as the live one (js/backend.js), but everything is made up and lives only in this
// browser tab. Nothing here reads or writes real emails, orders or money. The screens show a clear DEMO label.
window.DemoBackend = (() => {
  const D = window.SUPPORT_DATA;
  const { colorFor } = window.U;
  const wait = (ms = 250) => new Promise((r) => setTimeout(r, ms));
  const uid = () => 'demo-' + Math.random().toString(36).slice(2, 10);
  const ACTION_TYPE = { cancel_vip: 'cancel_vip', multi_refund: 'refund_last_charge', refund: 'refund', damaged: 'replacement', chargeback: 'refund', address: 'update_address' };
  const CLAIM = /\b(i'?ve|i have|we'?ve|has been|is now|i'?m refunding)\b[^.]{0,40}\b(refund|cancel|updated|replacement)/i;
  const B = { mode: 'demo', enabled: true };
  const store = { id: 'demo', slug: 'demo', name: 'Demo Store', support_email: 'support@demo-store.example', shopify_domain: 'demo-store.myshopify.com', color: '#3b82f6', signature: 'Demo Store Support', tone: 'Friendly & short',
    rep_hourly_rate: 17, minutes_per_email: 4, paused: false, ai_monthly_limit_usd: 20, auto_daily_cap: 50, thread_daily_cap: 2, retention_days: null, membership_name: 'VIP membership', alert_topic: null, timezone: 'America/Los_Angeles', csat_on: false };
  let lessons = [], spots = null;
  const MONEY = ['refund', 'refund_last_charge', 'cancel_vip'];
  const needsAction = (t) => MONEY.includes(t.suggestedAction) && !actions.some((a) => a.customer_id === t.customer.id && MONEY.includes(a.type) && ['done', 'done_manual'].includes(a.status));
  let playbook, tickets, events = [], actions = [], listeners = [], timer = null;

  function build() {
    playbook = D.CATEGORIES.map((c, i) => ({ store_id: 'demo', id: c.id, sort: i, name: c.name, icon: c.icon, color: c.color, mode: c.mode, rule: c.rule, example: c.example, action_type: ACTION_TYPE[c.id] && c.action ? ACTION_TYPE[c.id] : null, action_label: c.action, custom: false }));
    tickets = D.tickets.map(norm);
    events = [];
    tickets.slice(0, 25).reverse().forEach((t) => { ev('received', `Email received from ${t.customer.name}`, `"${t.subject}"`, t.id); if (t.status === 'resolved') ev('sent', `Email sent to ${t.customer.first}`, 'AI draft, approved by you', t.id); if (t.status === 'escalated') ev('escalated', `Needs you: ${t.escalateReason}`, t.customer.name, t.id); if (t.status === 'pending') ev('draft', 'Draft ready for approval', t.customer.name, t.id); });
    events.forEach((e, i) => (e.created_at = new Date(Date.now() - (events.length - i) * 70000).toISOString()));
  }
  function norm(o) {
    const pb = D.CATEGORIES.find((c) => c.id === o.category);
    const verified = o.category !== 'never_signed_up';
    const flags = o.status !== 'resolved' && CLAIM.test(o.reply) ? [{ code: 'claim', level: 'block', text: `This reply says something was done (${pb.action || 'an action'}), but nothing shows it was done. Do it first, or change the wording.` }] : [];
    return {
      id: o.id, storeId: 'demo', status: o.status, category: o.category, subject: o.subject, source: 'mail', urgent: o.status === 'escalated', escalateReason: o.status === 'escalated' ? 'Mentions their bank' : '', skipReason: '',
      resolution: o.status === 'resolved' ? 'ai_approved' : '', confidence: o.confidence, sentiment: o.sentiment, draft: o.reply, draftOriginal: o.reply, flags,
      facts: { customerEmail: o.customer.email, orderVerified: verified, orderMismatch: false, order: verified ? { name: '#' + o.order, product: o.product, total: o.amount, currency: 'USD', fulfillment: 'FULFILLED', trackingUrl: 'https://track.demo-store.example/' + o.order, carrier: 'Yanwen', address: '123 Main St, Phoenix AZ 85001', createdAt: new Date(o.time - 9 * 86400000).toISOString(), email: o.customer.email } : null,
        membership: { customerId: 'cus_demo', subscriptionStatus: 'active', memberships: [{ id: 'sub_demo_' + o.id, status: 'active', price: { amount: 3999, currency: 'USD' }, nextBillingAt: new Date(Date.now() + 12 * 86400000).toISOString(), billingFrequency: '28 days' }],
          charges: [{ orderId: 'ord_demo_' + o.id, createdAt: new Date(o.time - 3 * 86400000).toISOString(), total: { amount: 3999, currency: 'USD' }, refunded: null, refundable: 3999, isMembership: true, shopifyOrderNumber: null, chargedBack: false }], disputes: [] }, pastActions: [] },
      orderVerified: verified, order: verified ? String(o.order) : '', product: o.product, amount: o.amount, suggestedAction: ACTION_TYPE[o.category] && pb.action ? ACTION_TYPE[o.category] : '',
      time: new Date(o.time), updated: new Date(o.time), responseSec: o.responseSec, customer: { id: 'c-' + o.customer.email, name: o.customer.name, first: o.customer.first, email: o.customer.email, color: o.customer.color || colorFor(o.customer.email) },
      thread: o.thread.map((m, i) => ({ id: o.id + '-m' + i, from: m.from, by: m.from === 'us' ? 'human' : 'customer', text: m.text, time: new Date(m.time), fromName: '', unchanged: true, attachments: [] })),
    };
  }
  function ev(type, title, sub = '', ticket_id = null) { const e = { id: uid(), store_id: 'demo', ticket_id, type, title, sub, created_at: new Date().toISOString() }; events.unshift(e); if (events.length > 200) events.pop(); listeners.forEach((fn) => fn(e)); return e; }
  const find = (id) => { const t = tickets.find((x) => x.id === id); if (!t) throw new Error('Thread not found'); return t; };
  const stillBlocked = (t, text) => CLAIM.test(text) && !actions.some((a) => a.customer_id === t.customer.id && ['done', 'done_manual'].includes(a.status));

  // made-up emails keep arriving while the demo is open
  function simulate() {
    if (store.paused) return;
    const t = norm(D.makeTicket(0)); t.status = playbook.find((p) => p.id === t.category).mode === 'human' ? 'escalated' : 'pending'; t.urgent = t.status === 'escalated'; if (t.urgent) t.escalateReason = 'Mentions their bank';
    tickets.unshift(t);
    ev('received', `Email received from ${t.customer.name}`, `"${t.subject}"`, t.id);
    setTimeout(() => ev(t.status === 'escalated' ? 'escalated' : 'draft', t.status === 'escalated' ? `Needs you: ${t.escalateReason}` : 'Draft ready for approval', t.customer.name, t.id), 1500);
  }

  B.session = async () => ({ user: { email: 'demo@demo-store.example' } });
  B.whoami = async () => ({ ok: true, email: 'demo@demo-store.example', mfa_required: false, mfa_ok: true, stores: [{ store_id: 'demo', role: 'owner' }], can_create_store: false });
  B.signOut = async () => {};
  B.stores = async () => [store];
  B.load = async () => {
    if (!tickets) build();
    if (!timer && !window.__NO_DEMO_TIMER__) timer = setInterval(simulate, 30000);
    const out = tickets.filter((m) => m.status === 'resolved' && m.resolution !== 'skipped');
    const days = D.days.map((d, i) => ({ day: new Date(Date.now() - (13 - i) * 86400000).toISOString().slice(0, 10), automated: 0, approved: d.automated, manual: d.manual }));
    const replies = out.length;
    const byType = playbook.map((p) => { const ts = tickets.filter((t) => t.category === p.id); return { category: p.id, emails: ts.length, ai_auto: 0, ai_approved: ts.filter((t) => t.resolution === 'ai_approved').length, you: ts.filter((t) => ['you_edited', 'you_wrote'].includes(t.resolution)).length, skipped: ts.filter((t) => t.resolution === 'skipped').length, avg_response_sec: 0 }; }).filter((x) => x.emails);
    const pc = {}; tickets.forEach((t) => (pc[t.product] = (pc[t.product] || 0) + 1));
    const done = actions.filter((a) => ['done', 'done_manual'].includes(a.status));
    return { learned: 64, playbook: playbook.map((p) => ({ ...p })), tickets: tickets.slice(), more: false, days, events: events.slice(0, 100),
      stats: { emails_today: tickets.filter((t) => Date.now() - t.time < 86400000).length, customers_today: new Set(tickets.filter((t) => Date.now() - t.time < 86400000).map((t) => t.customer.email)).size, pending: tickets.filter((t) => t.status === 'pending').length, escalated: tickets.filter((t) => t.status === 'escalated').length, processing: 0,
        ai_auto_today: 0, ai_approved_today: tickets.filter((t) => t.resolution === 'ai_approved' && Date.now() - t.updated < 86400000).length, you_today: tickets.filter((t) => ['you_edited', 'you_wrote'].includes(t.resolution)).length, skipped_today: tickets.filter((t) => t.resolution === 'skipped').length, avg_response_sec: 0,
        replies_30d: replies, hours_saved_30d: (replies * store.minutes_per_email / 60).toFixed(1), ai_cost_30d: (replies * 0.004).toFixed(2), money_saved_30d: (replies * store.minutes_per_email / 60 * store.rep_hourly_rate - replies * 0.004).toFixed(2), ai_cost_today: '0.0320', ai_cost_month: (replies * 0.004).toFixed(2),
        refunds_30d: done.filter((a) => a.type === 'refund').length, refund_cents_30d: done.filter((a) => a.type === 'refund').reduce((n, a) => n + (a.amount_cents || 0), 0), vip_cancels_30d: done.filter((a) => a.type === 'cancel_vip').length },
      health: { last_mail_check: new Date().toISOString(), mail_errors: 0, stuck_jobs: 0, waiting_jobs: 0, queued_jobs: 0, unsure_sends: 0, unsure_actions: 0, errors_24h: 0 },
      readiness: playbook.map((p) => ({ category: p.id, reviewed: p.id === 'tracking' ? 37 : p.id === 'product_q' ? 12 : 4, unchanged: p.id === 'tracking' ? 35 : p.id === 'product_q' ? 11 : 3 })),
      byType, byProduct: Object.entries(pc).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([product, emails]) => ({ product, emails })),
      lessons: lessons.slice(), spots: (spots ??= tickets.filter((t) => t.status === 'resolved' && t.thread.some((m) => m.from === 'us')).slice(0, 2).map((t) => ({ id: uid(), ticket_id: t.id, message_id: t.thread.find((m) => m.from === 'us').id, verdict: null }))),
      quality: { csat_good_30d: 0, csat_bad_30d: 0, spot_good_30d: spots.filter((c) => c.verdict === 'good').length, spot_bad_30d: spots.filter((c) => c.verdict === 'bad').length },
      todos: actions.filter((a) => ['todo', 'unknown'].includes(a.status)), unsure: [], jobs: [] };
  };
  B.loadOlder = async () => ({ tickets: [], more: false });
  B.ticket = async (id) => tickets.find((t) => t.id === id) || null;
  B.search = async (_s, q) => { q = q.toLowerCase(); return tickets.filter((t) => (t.customer.name + t.customer.email + t.subject + t.order).toLowerCase().includes(q)); };
  B.peek = async () => events[0]?.id || '';
  B.events = async (_s, type) => events.filter((e) => e.type === type).slice(0, 30);
  B.history = async () => [];
  B.subscribe = (_s, fn) => { listeners = [fn]; };
  B.checkNow = async () => { await wait(); simulate(); return { ok: true, inboxes: [{ inbox: store.support_email, saved: 1 }], jobs: { done: 1, waiting: 0, retry: 0, stuck: 0 } }; };

  B.act = async (p) => {
    await wait();
    const err = (m, info = {}) => { const e = new Error(m); e.info = info; throw e; };
    if (p.type === 'approve_all') {
      const list = tickets.filter((t) => t.status === 'pending'); const held = [], sent = [];
      for (const t of list) { if (t.flags.length) held.push({ id: t.id, who: t.customer.name, why: t.flags[0].text }); else { finish(t, t.draft, 'ai_approved'); sent.push(t.id); } }
      return { ok: true, sent: sent.length, failed: [], held, total: list.length };
    }
    if (['tick', 'check', 'retry', 'dismiss'].includes(p.type)) { const a = actions.find((x) => x.id === p.action_id); if (!a) err('Action not found'); a.status = p.type === 'dismiss' ? 'failed' : p.type === 'tick' ? 'done_manual' : 'done'; a.confirmed_at = new Date().toISOString(); unblock(a); return { ok: true, status: a.status, action: a }; }
    const t = find(p.ticket_id);
    if (p.type === 'send_reply' || p.type === 'mark_sent') {
      if (p.after) { const more = (p.body || '').trim(); if (!more) err('The reply is empty.'); if (stillBlocked(t, more)) err('This reply says something was done, but nothing shows it was done. Do it first, or change the wording.', { blocked: true }); if (t.thread[t.thread.length - 1].id !== p.after) return { ok: true, already: true }; finish(t, more, t.resolution); return { ok: true }; }
      const text = (p.body ?? t.draft).trim(); if (!text) err('The reply is empty.');
      if (stillBlocked(t, text)) err('This reply says something was done, but nothing shows it was done. Do it first, or change the wording.', { blocked: true });
      if (needsAction(t) && !p.no_action) err('Do the refund or cancel first. Then this reply can be sent.', { blocked: true, action_first: true });
      finish(t, text, text === t.draftOriginal ? 'ai_approved' : 'you_edited'); return { ok: true, unchanged: text === t.draftOriginal };
    }
    if (p.type === 'check_reply') { const b = stillBlocked(t, p.body || ''); return { ok: true, blocked: b, flags: b ? [{ code: 'claim', level: 'block', text: 'This reply says something was done, but nothing shows it was done. Do it first, or change the wording.' }] : [] }; }
    if (p.type === 'skip') { t.status = 'resolved'; t.resolution = 'skipped'; t.updated = new Date(); ev('draft', 'Skipped by you', 'No reply was sent', t.id); return { ok: true }; }
    if (p.type === 'redraft') { t.status = 'pending'; let lesson = null; if (p.instruction) { t.draft = `${t.draftOriginal}\n\n(DEMO) The real AI would rewrite this the way you said: "${p.instruction}"`; if (p.remember !== 'no') lessons.push((lesson = { id: uid(), text: p.instruction, category: p.remember === 'type' ? t.category : null })); } return { ok: true, drafted: true, note: null, lesson }; }
    if (p.type === 'action_preview') return { ok: true, customer_email: t.customer.email, suggested: t.suggestedAction, order: t.facts.order, reign: { connected: true, sandbox: true, error: null }, shopify: { connected: true }, membership: t.facts.membership, actions: actions.filter((a) => a.customer_id === t.customer.id) };
    const add = (type, extra) => { const a = { id: uid(), ticket_id: t.id, customer_id: t.customer.id, type, status: 'done', created_at: new Date().toISOString(), confirmed_at: new Date().toISOString(), ...extra }; actions.unshift(a); return a; };
    if (p.type === 'refund') { const c = t.facts.membership.charges.find((x) => x.orderId === p.reign_order_id); if (!c) err('That charge does not belong to this customer.'); if (p.amount_cents > c.refundable) err(`The most that can still be refunded on this charge is $${(c.refundable / 100).toFixed(2)}.`);
      const last = actions.find((a) => a.target_key === 'refund:' + c.orderId); if (last && last.id !== p.again_after) return { ok: true, already: true, status: 'done', message: 'This was already done.', action: last, refundable: c.refundable };
      c.refundable -= p.amount_cents; c.refunded = { amount: (c.refunded?.amount || 0) + p.amount_cents, currency: 'USD' };
      const a = add('refund', { target_key: 'refund:' + c.orderId, amount_cents: p.amount_cents, currency: 'USD', provider_ref: 'rfd_demo', note: `$${(p.amount_cents / 100).toFixed(2)} refunded (DEMO: no real money moved).` }); unblock(a); ev('action', `Refunded $${(p.amount_cents / 100).toFixed(2)} (demo)`, t.customer.name, t.id); return { ok: true, status: 'done', message: a.note, action: a }; }
    if (p.type === 'cancel_membership') { const m = t.facts.membership.memberships.find((x) => x.id === p.subscription_id); if (!m) err('Pick which membership to cancel.'); if (m.status === 'canceled') return { ok: true, already: true, status: 'done', message: 'This was already done.' }; m.status = 'canceled';
      const a = add('cancel_vip', { target_key: 'cancel:' + m.id, provider_ref: m.id, note: 'Membership cancelled (DEMO: nothing real was changed).' }); unblock(a); ev('action', 'Membership cancelled (demo)', t.customer.name, t.id); return { ok: true, status: 'done', message: a.note, action: a }; }
    if (p.type === 'todo') { const a = add(p.todo_type, { status: 'todo', confirmed_at: null, target_key: 'todo:' + p.todo_type + ':' + t.id, note: p.note || { replacement: 'Create the free replacement order in Shopify', update_address: 'Change the shipping address on the order in Shopify' }[p.todo_type] || 'Manual step' }); return { ok: true, status: 'todo', action: a }; }
    if (p.type === 'change_address') { const a = add('update_address', { target_key: 'address:' + t.id, note: 'Address changed (DEMO).' }); unblock(a); return { ok: true, status: 'done', message: a.note, action: a }; }
    err('Not available in the demo.');
  };
  function unblock(a) { tickets.filter((t) => t.customer.id === a.customer_id).forEach((t) => (t.flags = t.flags.filter((f) => f.level !== 'block'))); }
  function finish(t, text, resolution) { t.status = 'resolved'; t.resolution = resolution; t.draft = text; t.urgent = false; t.updated = new Date(); t.thread.push({ id: uid(), from: 'us', by: 'human', text, time: new Date(), attachments: [] }); ev('sent', `Email sent to ${t.customer.first} (demo)`, resolution === 'ai_approved' ? 'AI draft, approved by you' : 'Written or edited by you', t.id); }

  B.actionTotals = async () => [{ type: 'refund', cents: 3999, at: new Date() }, { type: 'cancel_vip', cents: null, at: new Date() }];
  B.admin = async (p) => {
    if (p.action === 'reign_totals') return { connected: false };
    await wait();
    const err = (m, info = {}) => { const e = new Error(m); e.info = info; throw e; };
    switch (p.action) {
      case 'status': return { ok: true, role: 'owner', has: { shopify: true, reign: true, reign_meta: { mode: 'test' }, ai: true, ai_shared: false }, connections: [{ id: 'demo-conn', provider: 'imap', email: store.support_email, status: 'active', last_ok_at: new Date().toISOString(), last_error: null, start_at: new Date().toISOString(), config: {} }], health: (await B.load()).health,
        people: [{ user_id: 'u1', role: 'owner', email: 'demo@demo-store.example' }], invites: [], sign_in_ready: { google: false, microsoft: false }, encryption_ready: true,
        presets: { yahoo: { label: 'Yahoo Mail', help: 'Yahoo → Account security → External connections → Create app password' }, aol: { label: 'AOL Mail', help: 'AOL → Account security → External connections → Create app password' }, gmail_app: { label: 'Gmail (app password)', help: 'Google Account → Security → App passwords' }, zoho: { label: 'Zoho Mail', help: 'Zoho → Security → App passwords' } } };
      case 'set_paused': store.paused = !!p.paused; return { ok: true };
      case 'save_settings': Object.assign(store, p.settings); return { ok: true, store };
      case 'save_playbook': { const it = p.item; let row = playbook.find((x) => x.id === it.id);
        if (it.mode === 'auto' && row && row.mode !== 'auto') { if (row.action_type || ['refund', 'cancel_vip', 'unknown_charge', 'never_signed_up', 'multi_refund', 'chargeback'].includes(row.id)) err(`"${row.name}" can never send on its own. Refunds, cancels, charge questions, chargebacks and anything with an action always need you.`); err(`Not yet. Auto-send unlocks after 50 approved drafts with at least 92% sent unchanged.`); }
        if (!row) { row = { store_id: 'demo', id: (it.name || 'type').toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 40), sort: playbook.length, icon: 'tag', color: '#8b5cf6', mode: 'draft', rule: '', example: '', action_type: null, custom: true }; playbook.push(row); }
        Object.assign(row, { name: it.name ?? row.name, rule: it.rule ?? row.rule, example: it.example ?? row.example, mode: it.mode ?? row.mode }); return { ok: true, item: row }; }
      case 'add_lesson': lessons.push({ id: uid(), text: p.text, category: p.category || null }); return { ok: true };
      case 'delete_lesson': lessons = lessons.filter((l) => l.id !== p.lesson_id); return { ok: true };
      case 'spot_check': { const c = spots.find((x) => x.id === p.check_id); c.verdict = p.verdict; if (p.note) lessons.push({ id: uid(), text: p.note, category: null }); return { ok: true, stopped: null }; }
      case 'delete_playbook': playbook = playbook.filter((x) => x.id !== p.playbook_id || !x.custom); return { ok: true };
      case 'undo_playbook': err('There is nothing to undo.');
      case 'test_rule': return { ok: true, draft: 'Hi there,\n\n(DEMO) This is where the reply written with your edited rule would show.\n\nDemo Store Support', category: p.item?.id, confidence: 0.9, flags: [], note: 'This was only a test. Nothing was saved or sent.' };
      case 'paste': { const email = (p.customer_email || (p.text.match(/[\w.+-]+@[\w-]+\.[\w.]+/) || [])[0] || '').toLowerCase(); if (!email) err('The customer\'s email address was not in what you pasted. Type it in the "Customer email" box: the order is found by it.', { need_email: true });
        const o = D.makeTicket(0); o.customer.email = email; o.customer.name = email.split('@')[0]; o.customer.first = o.customer.name; o.category = 'tracking'; o.subject = p.subject || 'Pasted email'; o.body = p.text; o.thread = [{ from: 'customer', text: p.text, time: new Date() }];
        o.reply = `Hi there,\n\nGreat news, your order #${o.order} is on its way! Track it here: https://track.demo-store.example/${o.order}\n\nDemo Store Support`; o.status = 'pending';
        const t = norm(o); t.source = 'paste'; tickets.unshift(t); return { ok: true, ticket_id: t.id, customer_email: email, note: null }; }
      case 'delete_customer': tickets = tickets.filter((t) => t.customer.id !== p.customer_id); return { ok: true, note: 'Deleted (demo).' };
      case 'test': return { ok: true, results: p.service === 'all' ? ['shopify', 'reign', 'ai'].map((x) => ({ service: x, ok: true, detail: 'Works (demo).' })) : [{ service: p.service || 'mail', ok: true, detail: 'Works (demo).' }] };
      default: err('This needs the real app. In the demo nothing is connected to real services.');
    }
  };
  B._inject = (o) => { if (!tickets) build(); const t = norm({ ...D.makeTicket(0), ...o }); Object.assign(t, o.over || {}); tickets.unshift(t); return t; };       // used by the screen tests
  B._reset = () => { tickets = null; actions = []; lessons = []; spots = null; build(); };
  B._event = (type, title, sub) => { if (!tickets) build(); return ev(type, title, sub); };
  B._empty = () => { build(); tickets = []; events = []; actions = []; spots = []; D.days.forEach((d) => { d.automated = 0; d.manual = 0; }); };
  return B;
})();
