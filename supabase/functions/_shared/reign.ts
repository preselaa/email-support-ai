// Reign CRM (VIP memberships). Fill in once you have Reign's API docs + key.
// Until then, actions return "manual" and the dashboard tells you to do it in Reign.
const KEY = Deno.env.get('REIGN_API_KEY') ?? '';
const BASE = Deno.env.get('REIGN_API_URL') ?? '';

export const reignReady = () => !!(KEY && BASE);

export async function cancelVip(email: string): Promise<{ manual: boolean; detail: string }> {
  if (!reignReady()) return { manual: true, detail: `Cancel VIP for ${email} in Reign (app.reign.com). Reign API not connected yet.` };
  // TODO: replace with Reign's real endpoint once confirmed.
  const r = await fetch(`${BASE}/subscriptions/cancel`, { method: 'POST', headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ email }) });
  if (!r.ok) throw new Error(`Reign ${r.status}: ${await r.text()}`);
  return { manual: false, detail: 'Cancelled in Reign' };
}

export async function refundLastCharge(email: string): Promise<{ manual: boolean; detail: string }> {
  if (!reignReady()) return { manual: true, detail: `Refund the last VIP charge for ${email} in Reign. Reign API not connected yet.` };
  const r = await fetch(`${BASE}/subscriptions/refund-last`, { method: 'POST', headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ email }) });
  if (!r.ok) throw new Error(`Reign ${r.status}: ${await r.text()}`);
  return { manual: false, detail: 'Refunded last charge in Reign' };
}
