// Reign CRM (memberships). Fill in the real endpoints once Reign's API docs are confirmed.
// Until then every action returns "manual" and the dashboard tells you to do it in Reign.
export class Reign {
  constructor(private c: { url: string; key: string }) {}
  get ready() { return !!(this.c.url && this.c.key); }

  private async post(path: string, body: unknown) {
    const r = await fetch(`${this.c.url}${path}`, { method: 'POST', headers: { Authorization: `Bearer ${this.c.key}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!r.ok) throw new Error(`Reign ${r.status}: ${(await r.text()).slice(0, 200)}`);
  }
  async ping(): Promise<string> { return this.ready ? 'Saved. Reign has no test call yet.' : 'Not connected (optional).'; }
  async cancelVip(email: string): Promise<{ manual: boolean; detail: string }> {
    if (!this.ready) return { manual: true, detail: `Cancel the membership for ${email} in Reign. Reign API not connected yet.` };
    await this.post('/subscriptions/cancel', { email });   // TODO: replace with Reign's real endpoint
    return { manual: false, detail: 'Cancelled in Reign' };
  }
  async refundLastCharge(email: string): Promise<{ manual: boolean; detail: string }> {
    if (!this.ready) return { manual: true, detail: `Refund the last membership charge for ${email} in Reign. Reign API not connected yet.` };
    await this.post('/subscriptions/refund-last', { email });   // TODO: replace with Reign's real endpoint
    return { manual: false, detail: 'Refunded last charge in Reign' };
  }
}
