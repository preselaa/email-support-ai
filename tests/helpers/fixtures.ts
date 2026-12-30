import type { InEmail, Facts, OrderFacts } from '../../supabase/functions/_shared/types.ts';

let n = 0;
export function email(over: Partial<InEmail> = {}): InEmail {
  n++;
  return {
    providerId: 'p' + n, providerThreadId: null, messageId: `<m${n}@mail.example>`, inReplyTo: null, references: [],
    subject: 'Where is my order?', fromEmail: 'dana@example.com', fromName: 'Dana Lee', replyTo: null, toEmails: ['support@presela.com'],
    date: new Date('2026-12-20T18:00:00Z'), text: 'Hi, where is my order?', original: 'Hi, where is my order?', headers: {}, attachments: [], ...over,
  };
}

export function order(over: Partial<OrderFacts> = {}): OrderFacts {
  return {
    source: 'shopify', id: 'gid://shopify/Order/9001', legacyId: '9001', name: '#48213', email: 'dana@example.com', createdAt: '2026-12-03T15:00:00Z',
    total: '24.95', currency: 'USD', product: 'Magnetic Pickup Tool', items: [{ title: 'Magnetic Pickup Tool', quantity: 1, price: '14.95' }],
    fulfillment: 'FULFILLED', trackingUrl: 'https://track.example/YT123', trackingNumber: 'YT123', carrier: 'Yanwen', address: '12 Oak St, Tampa FL 33602', gateways: ['manual'], ...over,
  };
}

export function facts(over: Partial<Facts> = {}): Facts {
  return { customerEmail: 'dana@example.com', order: order(), orderVerified: true, orderMismatch: false, membership: null, pastActions: [], ...over };
}
