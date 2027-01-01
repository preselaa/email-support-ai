// Shared types. Everything in _shared runs the same in Supabase (Deno) and in Node (tests, optional worker).
// deno-lint-ignore-file no-explicit-any
export type Any = any;

export interface Db {
  q<T = Any>(sql: string, params?: unknown[]): Promise<T[]>;
  tx<T>(fn: (db: Db) => Promise<T>): Promise<T>;
}

export interface FileStore {
  put(path: string, bytes: Uint8Array, contentType: string): Promise<void>;
  signedUrl(path: string, seconds: number): Promise<string>;
  remove(paths: string[]): Promise<void>;
}

export type Caller = { userId: string; email: string; aal: string; emailConfirmed: boolean } | null;      // emailConfirmed: they proved the address is theirs

export interface Deps {
  db: Db;
  fetch: typeof fetch;
  now: () => Date;
  env: (key: string) => string | undefined;
  files: FileStore;
  sleep: (ms: number) => Promise<void>;
  // builds the right mail plug for a saved connection (tests swap in a fake)
  mail: (conn: Any, secret: Any) => Promise<MailPlug> | MailPlug;
  verifyUser: (bearer: string) => Promise<Caller>;
  inviteUser?: (email: string) => Promise<'sent' | 'exists'>;
}

// ---------- Mail ----------
export type Attachment = { filename: string; contentType: string; size: number; content: Uint8Array | null };

export type InEmail = {
  providerId: string;                 // the inbox's own id for this email. Used to never save it twice
  providerThreadId: string | null;
  messageId: string | null;           // Message-ID header
  inReplyTo: string | null;
  references: string[];
  subject: string;
  fromEmail: string;
  fromName: string;
  replyTo: string | null;             // Reply-To address, when the sender set one
  toEmails: string[];
  date: Date;
  text: string;                       // clean text, reply history removed
  original: string;                   // exactly as it arrived
  headers: Record<string, string>;    // lower-case names
  attachments: Attachment[];
};

// an email from the Sent folder, with the one it answers when that is still in the inbox or archive
export type SentEmail = InEmail & { answered: InEmail | null };

export type OutMail = {
  from: { email: string; name: string };
  to: { email: string; name?: string };
  subject: string;
  text: string;
  messageId: string;                  // we choose it, so the customer's reply threads back
  inReplyTo?: string | null;
  references?: string[];
  providerThreadId?: string | null;    // Gmail keeps replies together with this
};

export type FetchResult = { emails: InEmail[]; cursor: Any; more: boolean };

// The six things every mail plug does: connect (its constructor), test, read new mail, read a thread, send, disconnect.
export interface MailPlug {
  test(): Promise<string>;
  /** First cursor for a new connection: "start here", so only mail that arrives later is read. */
  startCursor(since: Date | null): Promise<Any>;
  fetchNew(cursor: Any, limit: number): Promise<FetchResult>;
  fetchSent?(cursor: Any, limit: number): Promise<{ emails: SentEmail[]; cursor: Any }>;      // read only. Only the IMAP plug has it so far
  saveSent?(mail: OutMail, at: Date): Promise<void>;      // puts a copy of an already sent email in the Sent folder (IMAP only)
  fetchThread(ref: { providerThreadId: string | null; messageId: string | null }): Promise<InEmail[]>;
  send(mail: OutMail): Promise<{ providerMessageId: string | null }>;
  disconnect(): Promise<void>;
  /** refreshed sign-in tokens to save, if any */
  newSecret?(): Any | null;
}

// ---------- Orders and memberships ----------
export type OrderFacts = {
  source: 'shopify';
  id: string; legacyId: string; name: string;      // name is "#1234"
  email: string;
  createdAt: string | null;
  total: string; currency: string;
  product: string;
  items: { title: string; quantity: number; price: string }[];
  fulfillment: string;
  trackingUrl: string | null; trackingNumber: string | null; carrier: string | null;
  address: string;
  gateways: string[];
};

export type Money = { amount: number; currency: string };   // amount in cents

export type Charge = {
  orderId: string; createdAt: string | null;
  total: Money | null; refunded: Money | null; refundable: number;   // refundable in cents
  state: 'paid' | 'scheduled' | 'not_confirmed';      // only 'paid' means the customer's money was really taken
  isMembership: boolean; billingCycle: number | null; shopifyOrderNumber: string | null; chargedBack: boolean;
};

export type Membership = { id: string; status: string | null; price: Money | null; nextBillingAt: string | null; startedAt: string | null; canceledAt: string | null; billingFrequency: string | null };

export type ReignFacts = {
  customerId: string;
  subscriptionStatus: string | null;
  memberships: Membership[];
  charges: Charge[];
  disputes: { id: string; status: string | null; amount: Money | null; receivedDate: string | null }[];
};

export type Facts = {
  customerEmail: string;
  order: OrderFacts | null;
  orderVerified: boolean;
  orderMismatch: boolean;
  ordersBlocked?: boolean;             // they gave an order number that belongs to a different email
  membership: ReignFacts | null;
  pastActions: { type: string; status: string; amountCents: number | null; at: string }[];
};

export type Flag = { code: string; level: 'block' | 'warn'; text: string };
