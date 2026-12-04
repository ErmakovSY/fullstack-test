// SQLite state of the payment simulator (node:sqlite, no native build). Every row belongs to an
// account (API key), so tests that register their own account never see each other's data.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export interface Faults {
  /** Extra latency on every /v1 call. */
  latencyMs?: number;
  /** The next N /v1 calls answer with this status (500 or 503) without doing anything. */
  failNext?: { count: number; status: number };
  /**
   * The next N /v1 calls are processed, but the response is held for `hangMs` so the client
   * times out (a retry with the same Idempotency-Key must return the same object).
   */
  timeoutNext?: { count: number; hangMs?: number };
  /** Webhook delivery faults. */
  webhooks?: {
    /** Drop the next N events entirely (lost webhooks). */
    dropNext?: number;
    /** Delay every delivery by this much. */
    delayMs?: number;
    /** Deliver every event twice. */
    duplicate?: boolean;
    /** Hold events for this window and deliver the newest first. */
    reorderWindowMs?: number;
  };
  /** The next N refunds fail permanently (refund.failed). */
  failNextRefunds?: number;
  /** Processing time of the slow test card. */
  slowCardMs?: number;
}

export interface Account {
  apiKey: string;
  webhookUrl: string | null;
  webhookSecret: string;
  faults: Faults;
}

export type IntentStatus =
  'requires_payment_method' | 'processing' | 'succeeded' | 'failed' | 'canceled';

export interface Intent {
  id: string;
  accountKey: string;
  amount: number;
  currency: string;
  status: IntentStatus;
  expiresAt: number;
  metadata: Record<string, string>;
  returnUrl: string | null;
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
  /** When a processing payment settles (slow card). */
  settleAt: number | null;
  settleOutcome: 'succeeded' | 'failed' | null;
  createdAt: number;
}

export interface Refund {
  id: string;
  accountKey: string;
  intentId: string;
  amount: number;
  status: 'pending' | 'succeeded' | 'failed';
  failureReason: string | null;
  completeAt: number;
  outcome: 'succeeded' | 'failed';
  createdAt: number;
}

export interface WebhookEventRow {
  id: string;
  /** Insertion order (SQLite rowid); breaks ties between events created in the same ms. */
  seq?: number;
  accountKey: string;
  type: string;
  payload: string;
  status: 'pending' | 'delivered' | 'dropped' | 'failed';
  attempts: number;
  nextAttemptAt: number;
  lastError: string | null;
  deliveredAt: number | null;
  createdAt: number;
}

type Row = Record<string, unknown>;

/** SQLite TEXT/INTEGER column as a string (null stays null). */
const asText = (value: unknown): string | null => {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'bigint') return value.toString();
  return JSON.stringify(value);
};

export class Store {
  readonly db: DatabaseSync;

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS accounts (
        api_key TEXT PRIMARY KEY, webhook_url TEXT, webhook_secret TEXT NOT NULL,
        faults TEXT NOT NULL DEFAULT '{}');
      CREATE TABLE IF NOT EXISTS intents (
        id TEXT PRIMARY KEY, account_key TEXT NOT NULL, amount INTEGER NOT NULL,
        currency TEXT NOT NULL, status TEXT NOT NULL, expires_at INTEGER NOT NULL,
        metadata TEXT NOT NULL, return_url TEXT, last_error_code TEXT, last_error_message TEXT,
        settle_at INTEGER, settle_outcome TEXT, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS refunds (
        id TEXT PRIMARY KEY, account_key TEXT NOT NULL, intent_id TEXT NOT NULL,
        amount INTEGER NOT NULL, status TEXT NOT NULL, failure_reason TEXT,
        complete_at INTEGER NOT NULL, outcome TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS events (
        id TEXT PRIMARY KEY, account_key TEXT NOT NULL, type TEXT NOT NULL, payload TEXT NOT NULL,
        status TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, next_attempt_at INTEGER NOT NULL,
        last_error TEXT, delivered_at INTEGER, created_at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS events_due ON events (status, next_attempt_at);
      CREATE TABLE IF NOT EXISTS idempotency (
        account_key TEXT NOT NULL, key TEXT NOT NULL, request_hash TEXT NOT NULL,
        status_code INTEGER NOT NULL, response TEXT NOT NULL, created_at INTEGER NOT NULL,
        PRIMARY KEY (account_key, key));
    `);
  }

  static open(dataDir: string | null): Store {
    if (dataDir === null) return new Store(':memory:');
    mkdirSync(dataDir, { recursive: true });
    return new Store(join(dataDir, 'payment-sim.sqlite'));
  }

  close(): void {
    this.db.close();
  }

  // --- accounts -------------------------------------------------------------------------

  upsertAccount(account: Omit<Account, 'faults'>): Account {
    this.db
      .prepare(
        `INSERT INTO accounts (api_key, webhook_url, webhook_secret) VALUES (?, ?, ?)
         ON CONFLICT (api_key) DO UPDATE SET webhook_url = excluded.webhook_url,
           webhook_secret = excluded.webhook_secret`,
      )
      .run(account.apiKey, account.webhookUrl, account.webhookSecret);
    return this.getAccount(account.apiKey) as Account;
  }

  getAccount(apiKey: string): Account | null {
    const row = this.db.prepare('SELECT * FROM accounts WHERE api_key = ?').get(apiKey) as
      Row | undefined;
    if (!row) return null;
    return {
      apiKey: String(row.api_key),
      webhookUrl: asText(row.webhook_url),
      webhookSecret: String(row.webhook_secret),
      faults: JSON.parse(String(row.faults)) as Faults,
    };
  }

  setFaults(apiKey: string, faults: Faults): void {
    this.db
      .prepare('UPDATE accounts SET faults = ? WHERE api_key = ?')
      .run(JSON.stringify(faults), apiKey);
  }

  /** Clears the account's state (keeps the account itself). */
  reset(apiKey: string): void {
    for (const table of ['intents', 'refunds', 'events', 'idempotency']) {
      this.db.prepare(`DELETE FROM ${table} WHERE account_key = ?`).run(apiKey);
    }
    this.setFaults(apiKey, {});
  }

  // --- idempotency ----------------------------------------------------------------------

  getIdempotent(
    apiKey: string,
    key: string,
  ): { requestHash: string; statusCode: number; response: unknown } | null {
    const row = this.db
      .prepare('SELECT * FROM idempotency WHERE account_key = ? AND key = ?')
      .get(apiKey, key) as Row | undefined;
    if (!row) return null;
    return {
      requestHash: String(row.request_hash),
      statusCode: Number(row.status_code),
      response: JSON.parse(String(row.response)),
    };
  }

  saveIdempotent(
    apiKey: string,
    key: string,
    requestHash: string,
    statusCode: number,
    response: unknown,
  ): void {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO idempotency (account_key, key, request_hash, status_code, response, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(apiKey, key, requestHash, statusCode, JSON.stringify(response), Date.now());
  }

  // --- intents --------------------------------------------------------------------------

  insertIntent(intent: Intent): void {
    this.db
      .prepare(
        `INSERT INTO intents (id, account_key, amount, currency, status, expires_at, metadata,
           return_url, last_error_code, last_error_message, settle_at, settle_outcome, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        intent.id,
        intent.accountKey,
        intent.amount,
        intent.currency,
        intent.status,
        intent.expiresAt,
        JSON.stringify(intent.metadata),
        intent.returnUrl,
        intent.lastErrorCode,
        intent.lastErrorMessage,
        intent.settleAt,
        intent.settleOutcome,
        intent.createdAt,
      );
  }

  getIntent(id: string, apiKey?: string): Intent | null {
    const row = (
      apiKey === undefined
        ? this.db.prepare('SELECT * FROM intents WHERE id = ?').get(id)
        : this.db.prepare('SELECT * FROM intents WHERE id = ? AND account_key = ?').get(id, apiKey)
    ) as Row | undefined;
    return row ? toIntent(row) : null;
  }

  updateIntent(
    id: string,
    changes: Partial<
      Pick<Intent, 'status' | 'lastErrorCode' | 'lastErrorMessage' | 'settleAt' | 'settleOutcome'>
    >,
  ): void {
    const columns: Record<string, string> = {
      status: 'status',
      lastErrorCode: 'last_error_code',
      lastErrorMessage: 'last_error_message',
      settleAt: 'settle_at',
      settleOutcome: 'settle_outcome',
    };
    const entries = Object.entries(changes);
    if (entries.length === 0) return;
    const set = entries.map(([key]) => `${columns[key]} = ?`).join(', ');
    this.db
      .prepare(`UPDATE intents SET ${set} WHERE id = ?`)
      .run(...entries.map(([, value]) => (value === undefined ? null : value)), id);
  }

  dueSettlements(now: number): Intent[] {
    return (
      this.db
        .prepare(
          `SELECT * FROM intents WHERE status = 'processing' AND settle_at IS NOT NULL AND settle_at <= ?`,
        )
        .all(now) as Row[]
    ).map(toIntent);
  }

  // --- refunds --------------------------------------------------------------------------

  insertRefund(refund: Refund): void {
    this.db
      .prepare(
        `INSERT INTO refunds (id, account_key, intent_id, amount, status, failure_reason, complete_at, outcome, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        refund.id,
        refund.accountKey,
        refund.intentId,
        refund.amount,
        refund.status,
        refund.failureReason,
        refund.completeAt,
        refund.outcome,
        refund.createdAt,
      );
  }

  activeRefundFor(intentId: string): Refund | null {
    const row = this.db
      .prepare(`SELECT * FROM refunds WHERE intent_id = ? AND status <> 'failed' LIMIT 1`)
      .get(intentId) as Row | undefined;
    return row ? toRefund(row) : null;
  }

  getRefund(id: string, apiKey: string): Refund | null {
    const row = this.db
      .prepare('SELECT * FROM refunds WHERE id = ? AND account_key = ?')
      .get(id, apiKey) as Row | undefined;
    return row ? toRefund(row) : null;
  }

  dueRefunds(now: number): Refund[] {
    return (
      this.db
        .prepare(`SELECT * FROM refunds WHERE status = 'pending' AND complete_at <= ?`)
        .all(now) as Row[]
    ).map(toRefund);
  }

  completeRefund(id: string, status: 'succeeded' | 'failed', failureReason: string | null): void {
    this.db
      .prepare('UPDATE refunds SET status = ?, failure_reason = ? WHERE id = ?')
      .run(status, failureReason, id);
  }

  // --- webhook events -------------------------------------------------------------------

  insertEvent(event: WebhookEventRow): void {
    this.db
      .prepare(
        `INSERT INTO events (id, account_key, type, payload, status, attempts, next_attempt_at, last_error, delivered_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        event.id,
        event.accountKey,
        event.type,
        event.payload,
        event.status,
        event.attempts,
        event.nextAttemptAt,
        event.lastError,
        event.deliveredAt,
        event.createdAt,
      );
  }

  dueEvents(now: number, limit = 50): WebhookEventRow[] {
    return (
      this.db
        .prepare(
          `SELECT rowid AS seq, * FROM events WHERE status = 'pending' AND next_attempt_at <= ?
           ORDER BY next_attempt_at, rowid LIMIT ?`,
        )
        .all(now, limit) as Row[]
    ).map(toEvent);
  }

  listEvents(apiKey: string): WebhookEventRow[] {
    return (
      this.db
        .prepare('SELECT rowid AS seq, * FROM events WHERE account_key = ? ORDER BY rowid')
        .all(apiKey) as Row[]
    ).map(toEvent);
  }

  updateEvent(
    id: string,
    changes: Pick<
      WebhookEventRow,
      'status' | 'attempts' | 'nextAttemptAt' | 'lastError' | 'deliveredAt'
    >,
  ): void {
    this.db
      .prepare(
        'UPDATE events SET status = ?, attempts = ?, next_attempt_at = ?, last_error = ?, delivered_at = ? WHERE id = ?',
      )
      .run(
        changes.status,
        changes.attempts,
        changes.nextAttemptAt,
        changes.lastError,
        changes.deliveredAt,
        id,
      );
  }

  getEvent(id: string, apiKey: string): WebhookEventRow | null {
    const row = this.db
      .prepare('SELECT * FROM events WHERE id = ? AND account_key = ?')
      .get(id, apiKey) as Row | undefined;
    return row ? toEvent(row) : null;
  }
}

const str = asText;

function toIntent(row: Row): Intent {
  return {
    id: String(row.id),
    accountKey: String(row.account_key),
    amount: Number(row.amount),
    currency: String(row.currency),
    status: String(row.status) as IntentStatus,
    expiresAt: Number(row.expires_at),
    metadata: JSON.parse(String(row.metadata)) as Record<string, string>,
    returnUrl: str(row.return_url),
    lastErrorCode: str(row.last_error_code),
    lastErrorMessage: str(row.last_error_message),
    settleAt: row.settle_at === null ? null : Number(row.settle_at),
    settleOutcome: str(row.settle_outcome) as Intent['settleOutcome'],
    createdAt: Number(row.created_at),
  };
}

function toRefund(row: Row): Refund {
  return {
    id: String(row.id),
    accountKey: String(row.account_key),
    intentId: String(row.intent_id),
    amount: Number(row.amount),
    status: String(row.status) as Refund['status'],
    failureReason: str(row.failure_reason),
    completeAt: Number(row.complete_at),
    outcome: String(row.outcome) as Refund['outcome'],
    createdAt: Number(row.created_at),
  };
}

function toEvent(row: Row): WebhookEventRow {
  return {
    id: String(row.id),
    ...(row.seq === undefined ? {} : { seq: Number(row.seq) }),
    accountKey: String(row.account_key),
    type: String(row.type),
    payload: String(row.payload),
    status: String(row.status) as WebhookEventRow['status'],
    attempts: Number(row.attempts),
    nextAttemptAt: Number(row.next_attempt_at),
    lastError: str(row.last_error),
    deliveredAt: row.delivered_at === null ? null : Number(row.delivered_at),
    createdAt: Number(row.created_at),
  };
}
