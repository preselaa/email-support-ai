// Connects the dashboard to Supabase. If CONFIG is empty, the app runs on demo data.
window.Backend = (() => {
  const C = window.CONFIG || {};
  const enabled = !!(C.SUPABASE_URL && C.SUPABASE_ANON_KEY && window.supabase);
  const sb = enabled ? window.supabase.createClient(C.SUPABASE_URL, C.SUPABASE_ANON_KEY) : null;
  const COLORS = ['#3b82f6', '#a855f7', '#22c55e', '#f59e0b', '#ef4444', '#06b6d4', '#ec4899', '#8b5cf6'];
  const colorFor = (s) => COLORS[[...s].reduce((a, c) => a + c.charCodeAt(0), 0) % COLORS.length];
  const B = { enabled, live: false, sb, stats: null };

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

  B.loadAll = async (D) => {
    const [pb, tk, st, dv, ev] = await Promise.all([
      sb.from('playbook').select('*').order('sort'),
      sb.from('tickets').select('*, customers(name,email), messages(direction,body,sent_by,created_at)').order('created_at', { ascending: false }).limit(1000),
      sb.from('support_stats').select('*').single(),
      sb.from('daily_volume').select('*').order('day'),
      sb.from('events').select('*').order('created_at', { ascending: false }).limit(100),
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

  B.subscribe = (onEvent) => sb.channel('events').on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'events' }, p => onEvent(p.new)).subscribe();

  // type: 'send_reply' | 'run_suggested' | 'skip'
  B.act = async (ticketId, type, extra = {}) => {
    const { data, error } = await sb.functions.invoke('take-action', { body: { ticket_id: ticketId, type, ...extra } });
    if (error) throw error; if (data?.error) throw new Error(data.error); return data;
  };
  B.savePlaybook = (c) => sb.from('playbook').upsert({ id: c.id, name: c.name, icon: c.icon, color: c.color, mode: c.mode, rule: c.rule, example: c.example });
  B.saveSettings = (s) => sb.from('app_settings').update({ rep_hourly_rate: s.repHourly, minutes_per_email: s.minutesPerEmail, escalate_phone: s.escalatePhone, signature: s.signature, tone: s.tone }).eq('id', 1);
  B.setPaused = (paused) => sb.from('app_settings').update({ paused }).eq('id', 1);
  B.getSettings = async () => (await sb.from('app_settings').select('*').eq('id', 1).single()).data;
  return B;
})();
