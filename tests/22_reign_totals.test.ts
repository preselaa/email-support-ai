// Refund and cancel totals come from Reign's own dashboard numbers, by New York calendar days.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { totalsRange } from '../supabase/functions/_shared/reign.ts';

test('date ranges are New York calendar days, and never longer than Reign allows', () => {
  const now = new Date('2027-01-01T03:00:00Z');          // still Dec 31 in New York
  assert.deepEqual(totalsRange('today', now), { from: '2026-12-31', to: '2026-12-31' });
  assert.deepEqual(totalsRange('yesterday', now), { from: '2026-12-30', to: '2026-12-30' });
  assert.deepEqual(totalsRange('week', now), { from: '2026-12-25', to: '2026-12-31' });
  assert.deepEqual(totalsRange('month', now), { from: '2026-12-02', to: '2026-12-31' });
  assert.deepEqual(totalsRange('all', now), { from: '2025-12-31', to: '2026-12-31' });
});
