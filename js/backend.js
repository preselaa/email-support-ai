// The LIVE backend: talks to Supabase. Reading goes straight to the database (which only shows an invited, logged-in
// person their own stores). Every change goes through an edge function that checks who is asking.
// The demo (js/demo.js) offers the exact same functions on made-up data, so the screens are one piece of code.
window.LiveBackend = (() => {
  const C = window.CONFIG || {};
  const enabled = !!(C.SUPABASE_URL && C.SUPABASE_ANON_KEY && window.supabase);
  const sb = enabled ? window.supabase.createClient(C.SUPABASE_URL, C.SUPABASE_ANON_KEY) : null;
  const { colorFor } = window.U;
  const PAGE = 200;
  const TICKET = '*, customers(id,name,email), messages(id,direction,body,sent_by,created_at,from_name,unchanged,attachments(id,filename,is_image,size_bytes,storage_path))';
  const B = { mode: 'live', enabled, sb, channel: null };

  function mapTicket(r) {
    const msgs = (r.messages || []).slice().sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
    // an email whose sender could not be read has a stand-in address. Show it as what it is
    const real = r.customers?.email || '', email = real.startsWith('no-address:') ? '' : real, name = r.customers?.name || email || 'Unknown sender';
    const lastInId = [...msgs].reverse().find((m) => m.direction === 'in')?.id || null;       // the email a reply would answer
    const stale = !!r.draft_for_message && r.draft_for_message !== lastInId;                 // written for an earlier email: never show it as the next answer
    return {
      id: r.id, storeId: r.store_id, status: r.status, category: r.category || 'product_q', subject: r.subject || '(no subject)', source: r.source || 'mail',
      urgent: !!r.urgent, escalateReason: r.escalate_reason || '', skipReason: r.skip_reason || '', resolution: r.resolution || '',
      confidence: Number(r.confidence ?? 0), sentiment: r.sentiment || 'neutral', draft: stale ? '' : r.ai_draft || '', draftOriginal: stale ? '' : r.draft_original || '', flags: stale ? [] : r.draft_flags || [],
      facts: r.facts || null, orderVerified: !!r.order_verified, order: r.order_number || '', product: r.product || '', amount: r.amount, suggestedAction: r.suggested_action || '', csat: r.csat || '',
      lastInId,
      time: new Date(r.created_at), updated: new Date(r.updated_at), responseSec: r.first_response_sec || 0,
      customer: { id: r.customers?.id || r.customer_id, name, first: name.split(' ')[0], email, color: colorFor(email || name) },
      thread: msgs.map((m) => ({ id: m.id, from: m.direction === 'in' ? 'customer' : 'us', by: m.sent_by, text: m.body, time: new Date(m.created_at), fromName: m.from_name || '', unchanged: m.unchanged,
        attachments: (m.attachments || []).map((a) => ({ id: a.id, filename: a.filename, isImage: !!a.is_image, size: a.size_bytes, saved: !!a.storage_path })) })),
    };
  }
  const must = (r) => { if (r.error) throw new Error(r.error.message); return r.data; };

  // ----- login -----
  B.session = async () => (await sb.auth.getSession()).data.session;
  B.signIn = async (email, password) => { const { error } = await sb.auth.signInWithPassword({ email, password }); if (error) throw error; };
  B.signOut = () => sb.auth.signOut();
  B.forgot = async (email) => { const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname }); if (error) throw error; };
  B.setPassword = async (password) => { const { error } = await sb.auth.updateUser({ password }); if (error) throw error; };
  B.onAuth = (fn) => sb.auth.onAuthStateChange((ev) => fn(ev));
  // second code (authenticator app)
  B.mfaState = async () => {
    const lvl = must(await sb.auth.mfa.getAuthenticatorAssuranceLevel());
    const f = must(await sb.auth.mfa.listFactors());
    return { level: lvl.currentLevel, verified: (f.totp || []).filter((x) => x.status === 'verified'), all: f.all || [] };
  };
  B.mfaEnroll = async () => {
    const st = await B.mfaState();
    for (const f of st.all.filter((x) => x.status !== 'verified')) await sb.auth.mfa.unenroll({ factorId: f.id });       // clear half-finished tries
    const d = must(await sb.auth.mfa.enroll({ factorType: 'totp', friendlyName: 'Support AI ' + Date.now().toString(36) }));
    return { factorId: d.id, qr: d.totp.qr_code, secret: d.totp.secret };
  };
  B.mfaVerify = async (factorId, code) => { must(await sb.auth.mfa.challengeAndVerify({ factorId, code })); };

  // ----- calling the edge functions -----
  async function call(fn, body) {
    const { data, error } = await sb.functions.invoke(fn, { body });
    if (error) {
      let j = null; try { j = await error.context.json(); } catch { /* not JSON */ }
      const e = new Error(j?.error || error.message || 'Could not reach the server.'); e.status = error.context?.status; e.info = j || {}; throw e;
    }
    if (data?.error) { const e = new Error(data.error); e.info = data; throw e; }
    return data;
  }
  B.admin = (body) => call('store-admin', body);
  B.act = (body) => call('take-action', body);
  B.checkNow = (storeId) => call('process-inbox', { store_id: storeId });
  B.actionTotals = async (storeId) => must(await sb.from('actions').select('type,amount_cents,confirmed_at,created_at').eq('store_id', storeId).in('type', ['refund', 'refund_last_charge', 'cancel_vip']).in('status', ['done', 'done_manual']).order('created_at', { ascending: false }).limit(1000))
    .map((a) => ({ type: a.type, cents: a.amount_cents, at: new Date(a.confirmed_at || a.created_at) }));
  B.whoami = () => B.admin({ action: 'whoami' });

  // ----- reading -----
  B.stores = async () => must(await sb.from('stores').select('*').order('created_at'));
  B.load = async (storeId) => {
    const q = (t) => sb.from(t).select('*').eq('store_id', storeId);
    const [pb, tk, st, dv, ev, he, rd, lc, bt, bp, ac, ob, jb, le, sc, qu] = await Promise.all([
      q('playbook').order('sort'),
      sb.from('tickets').select(TICKET).eq('store_id', storeId).order('updated_at', { ascending: false }).range(0, PAGE - 1),
      q('support_stats').maybeSingle(), q('daily_volume').order('day'), q('events').order('created_at', { ascending: false }).limit(100),
      q('health').maybeSingle(), q('auto_readiness'), sb.from('playbook_examples').select('id', { count: 'exact', head: true }).eq('store_id', storeId), q('analytics_by_type'), q('analytics_by_product').order('emails', { ascending: false }).limit(8),
      sb.from('actions').select('id,ticket_id,customer_id,type,status,target_key,amount_cents,currency,note,provider_ref,created_at,confirmed_at').eq('store_id', storeId).in('status', ['todo', 'unknown']).order('created_at'),
      sb.from('outbox').select('id,ticket_id,to_email,subject,body,error,created_at').eq('store_id', storeId).eq('status', 'unknown'),
      sb.from('jobs').select('id,ticket_id,status,wait_reason,last_error,attempts,updated_at').eq('store_id', storeId).in('status', ['stuck', 'waiting']).limit(200),
      q('lessons').order('created_at'), q('spot_checks').order('week', { ascending: false }).limit(10), q('quality').maybeSingle(),
    ]);
    // The newest 200 threads are not enough: anything that still needs the owner is loaded too, however old it is.
    const rows = must(tk), have = new Set(rows.map((r) => r.id));
    const add = (r) => must(r).forEach((x) => { if (!have.has(x.id)) { have.add(x.id); rows.push(x); } });
    if (rows.length === PAGE) add(await sb.from('tickets').select(TICKET).eq('store_id', storeId).in('status', ['pending', 'escalated', 'open']).order('updated_at', { ascending: false }).limit(500));
    const missing = [...new Set([...must(ac), ...must(ob), ...must(jb), ...must(sc).filter((c) => !c.verdict)].map((x) => x.ticket_id).filter((id) => id && !have.has(id)))].slice(0, 100);
    if (missing.length) add(await sb.from('tickets').select(TICKET).in('id', missing));
    return {
      playbook: must(pb), tickets: rows.map(mapTicket), more: tk.data.length === PAGE, oldest: tk.data.length ? tk.data[tk.data.length - 1].updated_at : null, stats: must(st), days: must(dv), events: must(ev), health: must(he),
      readiness: must(rd), learned: lc.count ?? 0, byType: must(bt), byProduct: must(bp), todos: must(ac), unsure: must(ob), jobs: must(jb), lessons: must(le), spots: must(sc), quality: must(qu),
    };
  };
  B.loadOlder = async (storeId, beforeISO) => { const d = must(await sb.from('tickets').select(TICKET).eq('store_id', storeId).lt('updated_at', beforeISO).order('updated_at', { ascending: false }).range(0, PAGE - 1)); return { tickets: d.map(mapTicket), more: d.length === PAGE }; };
  B.ticket = async (id) => { const r = await sb.from('tickets').select(TICKET).eq('id', id).maybeSingle(); return r.data ? mapTicket(r.data) : null; };
  // Search the whole store (not just what is loaded): subject, order number, customer name or email.
  B.search = async (storeId, text) => {
    const s = text.replace(/[%,()*\\]/g, ' ').trim(); if (s.length < 2) return [];
    const cust = must(await sb.from('customers').select('id').eq('store_id', storeId).or(`email.ilike.%${s}%,name.ilike.%${s}%`).limit(50)).map((c) => c.id);
    const a = must(await sb.from('tickets').select(TICKET).eq('store_id', storeId).or(`subject.ilike.%${s}%,order_number.ilike.%${s.replace('#', '')}%`).order('updated_at', { ascending: false }).limit(100));
    const b = cust.length ? must(await sb.from('tickets').select(TICKET).eq('store_id', storeId).in('customer_id', cust).order('updated_at', { ascending: false }).limit(100)) : [];
    const seen = new Set(); return [...a, ...b].filter((t) => !seen.has(t.id) && seen.add(t.id)).map(mapTicket);
  };
  // a tiny "did anything change?" read
  B.peek = async (storeId) => {
    const newest = (t, col) => sb.from(t).select(col).eq('store_id', storeId).order(col, { ascending: false }).limit(1);
    const [a, b] = await Promise.all([newest('tickets', 'updated_at'), newest('events', 'created_at')]);
    return `${must(a)[0]?.updated_at || ''}|${must(b)[0]?.created_at || ''}`;
  };
  B.events = async (storeId, type) => must(await sb.from('events').select('*').eq('store_id', storeId).eq('type', type).order('created_at', { ascending: false }).limit(30));
  B.history = async (storeId) => must(await sb.from('playbook_history').select('id,playbook_id,created_at').eq('store_id', storeId).order('created_at', { ascending: false }).limit(50));
  B.subscribe = (storeId, onEvent) => {
    if (B.channel) sb.removeChannel(B.channel);
    B.channel = sb.channel('events-' + storeId).on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'events', filter: 'store_id=eq.' + storeId }, (p) => onEvent(p.new)).subscribe();
  };
  return B;
})();
