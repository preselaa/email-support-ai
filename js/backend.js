// Connects the dashboard to Supabase. If CONFIG is empty, the app runs on demo data.
window.Backend = (() => {
  const C = window.CONFIG || {};
  const enabled = !!(C.SUPABASE_URL && C.SUPABASE_ANON_KEY && window.supabase);
  const sb = enabled ? window.supabase.createClient(C.SUPABASE_URL, C.SUPABASE_ANON_KEY) : null;
  const COLORS = ['#3b82f6', '#a855f7', '#22c55e', '#f59e0b', '#ef4444', '#06b6d4', '#ec4899', '#8b5cf6'];
  const colorFor = (s) => COLORS[[...s].reduce((a, c) => a + c.charCodeAt(0), 0) % COLORS.length];
  const B = { enabled, live: false, sb, stats: null, storeId: null, channel: null };

  function mapTicket(r) {
    const msgs = (r.messages || []).sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
    const name = r.customers?.name || r.customers?.email || 'Customer';
    return {
      id: r.id, dbId: r.id, category: r.category || 'product_q', subject: r.subject || '(no subject)',
      customer: { name, first: name.split(' ')[0], email: r.customers?.email || '', color: colorFor(r.customers?.email || name) },
      body: msgs.find(m => m.direction === 'in')?.body || '', order: r.order_number || '—', product: r.product || '—', amount: r.amount ?? '0.00',
      status: r.status, confidence: r.confidence ?? 0, reply: r.ai_draft || '', sentiment: r.sentiment || 'neutral',
      responseSec: r.first_response_sec || 0, time: new Date(r.created_at), actionDone: r.action_done, suggestedAction: r.suggested_action,
      thread: msgs.map(m => ({ from: m.direction === 'in' ? 'customer' : 'us', text: m.body, time: new Date(m.created_at), by: m.sent_by })),
    };
  }

  B.listStores = async () => { const { data, error } = await sb.from('stores').select('*').order('created_at'); if (error) throw error; return data; };

  B.loadAll = async (D, storeId) => {
    B.storeId = storeId;
    const [pb, tk, st, dv, ev] = await Promise.all([
      sb.from('playbook').select('*').eq('store_id', storeId).order('sort'),
      sb.from('tickets').select('*, customers(name,email), messages(direction,body,sent_by,created_at)').eq('store_id', storeId).order('created_at', { ascending: false }).limit(1000),
      sb.from('support_stats').select('*').eq('store_id', storeId).maybeSingle(),
      sb.from('daily_volume').select('*').eq('store_id', storeId).order('day'),
      sb.from('events').select('*').eq('store_id', storeId).order('created_at', { ascending: false }).limit(100),
    ]);
    for (const r of [pb, tk, st, dv, ev]) if (r.error) throw r.error;
    if (pb.data.length) { D.CATEGORIES.length = 0; pb.data.forEach(p => D.CATEGORIES.push({ id: p.id, name: p.name, icon: p.icon, color: p.color, mode: p.mode, rule: p.rule, example: p.example, action: p.action_label, actionType: p.action_type })); }
    D.tickets.length = 0; tk.data.forEach(r => D.tickets.push(mapTicket(r)));
    D.days.length = 0; dv.data.forEach(d => D.days.push({ label: new Date(d.day + 'T12:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' }), automated: d.automated, manual: d.manual }));
    B.stats = st.data; B.events = ev.data; B.live = true;
  };

  B.refreshTicket = async (id, D) => {
    const { data } = await sb.from('tickets').select('*, customers(name,email), messages(direction,body,sent_by,created_at)').eq('id', id).single();
    if (!data) return; const t = mapTicket(data); const i = D.tickets.findIndex(x => x.id === id);
    if (i >= 0) D.tickets[i] = t; else D.tickets.unshift(t);
  };

  B.subscribe = (storeId, onEvent) => {
    if (B.channel) sb.removeChannel(B.channel);
    B.channel = sb.channel('events-' + storeId).on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'events', filter: 'store_id=eq.' + storeId }, p => onEvent(p.new)).subscribe();
  };

  // type: 'send_reply' | 'run_suggested' | 'skip'
  B.act = async (ticketId, type, extra = {}) => {
    const { data, error } = await sb.functions.invoke('take-action', { body: { ticket_id: ticketId, type, ...extra }, headers: await authHeaders() });
    if (error) throw new Error(await errText(error)); if (data?.error) throw new Error(data.error); return data;
  };
  // Logged in -> the session is sent automatically. Otherwise (testing, no login) use the setup password.
  async function authHeaders() {
    const { data } = await sb.auth.getSession(); if (data?.session) return {};
    return { 'x-setup-token': sessionStorage.getItem('psa_setup') || await B.unlock() };
  }
  async function errText(error) { try { const j = await error.context.json(); return j.error || error.message; } catch { return error.message; } }

  B.savePlaybook = (storeId, c) => sb.from('playbook').upsert({ store_id: storeId, id: c.id, name: c.name, icon: c.icon, color: c.color, mode: c.mode, rule: c.rule, example: c.example }, { onConflict: 'store_id,id' });
  B.saveSettings = (storeId, s) => sb.from('stores').update({ rep_hourly_rate: s.repHourly, minutes_per_email: s.minutesPerEmail, escalate_phone: s.escalatePhone, signature: s.signature, tone: s.tone }).eq('id', storeId);
  B.setPaused = (storeId, paused) => sb.from('stores').update({ paused }).eq('id', storeId);

  // ----- Store setup (keys never come back to the browser; only "set / not set") -----
  B.hasToken = () => !!sessionStorage.getItem('psa_setup');
  B.unlock = async () => {
    const tok = await window.modal({ title: 'Setup password', body: 'This is the SETUP_TOKEN you set in Supabase (README, step 4). It protects your API keys until login is turned on.', icon: 'key-round', input: 'Setup password', inputType: 'password', confirm: 'Unlock', cancel: 'Cancel' });
    if (!tok) throw new Error('Cancelled');
    sessionStorage.setItem('psa_setup', tok); return tok;
  };
  B.admin = async (payload) => {
    const tok = sessionStorage.getItem('psa_setup') || await B.unlock();
    const { data, error } = await sb.functions.invoke('store-admin', { body: payload, headers: { 'x-setup-token': tok } });
    if (error) { if (error.context?.status === 401) sessionStorage.removeItem('psa_setup'); throw new Error(await errText(error)); }
    if (data?.error) throw new Error(data.error);
    return data;
  };
  B.fetchNow = async (storeId) => {
    const { data, error } = await sb.functions.invoke('process-inbox', { body: { store_id: storeId }, headers: await authHeaders() });
    if (error) throw new Error(await errText(error)); if (!data?.ok) throw new Error(data?.error || 'Failed');
    const r = data.results?.[0] || {}; if (r.error) throw new Error(r.error); return r;
  };
  return B;
})();
