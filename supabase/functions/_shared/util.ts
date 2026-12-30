import type { Deps, Any } from './types.ts';

export class HttpError extends Error { constructor(public status: number, message: string, public extra: Any = {}) { super(message); } }
export const bad = (msg: string, extra: Any = {}) => new HttpError(400, msg, extra);

export async function event(d: Pick<Deps, 'db'>, storeId: string, ticketId: string | null, type: string, title: string, sub = '') {
  await d.db.q('insert into events (store_id, ticket_id, type, title, sub) values ($1, $2, $3, $4, $5)', [storeId, ticketId, type, title.slice(0, 200), sub.slice(0, 300)]);
}

/** Phone alert through ntfy (free). Never contains customer details: just "something needs you". */
export async function alertOwner(d: Deps, store: Any, title: string, ticketId: string | null = null) {
  await event(d, store.id, ticketId, 'alert', title);
  if (!store.alert_topic) return;
  try {
    await d.fetch(`${d.env('NTFY_URL') ?? 'https://ntfy.sh'}/${encodeURIComponent(store.alert_topic)}`, { method: 'POST', headers: { Title: `${store.name} support`, Priority: 'high', Tags: 'rotating_light' }, body: title.slice(0, 200) });
  } catch { /* an alert that fails must never stop the email work */ }
}

export const errText = (e: unknown) => String((e as Error)?.message ?? e).slice(0, 400);
export const uuid = () => crypto.randomUUID();
export const usd = (cents: number) => `$${(cents / 100).toFixed(2)}`;
