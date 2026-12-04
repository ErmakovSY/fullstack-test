// SQLite state of the email simulator: accounts (API keys), sent messages, idempotency records.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export interface Faults {
  latencyMs?: number;
  /** The next N sends answer with this status (429, 500 or 503) and send nothing. */
  failNext?: { count: number; status: number; retryAfterSeconds?: number };
  /** The next N sends are accepted, but the response is held so the client times out. */
  timeoutNext?: { count: number; hangMs?: number };
  /** Recipients that hard-bounce (422, permanent). Addresses at @bounce.test always do. */
  bounce?: string[];
}

export interface Account {
  apiKey: string;
  faults: Faults;
}

export interface Message {
  id: string;
  accountKey: string;
  idempotencyKey: string | null;
  from: string;
  to: string;
  subject: string;
  html: string;
  text: string | null;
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
      CREATE TABLE IF NOT EXISTS accounts (api_key TEXT PRIMARY KEY, faults TEXT NOT NULL DEFAULT '{}');
      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY, account_key TEXT NOT NULL, idempotency_key TEXT, sender TEXT NOT NULL,
        recipient TEXT NOT NULL, subject TEXT NOT NULL, html TEXT NOT NULL, text TEXT,
        created_at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS messages_account ON messages (account_key, created_at);
      CREATE TABLE IF NOT EXISTS idempotency (
        account_key TEXT NOT NULL, key TEXT NOT NULL, request_hash TEXT NOT NULL,
        status_code INTEGER NOT NULL, response TEXT NOT NULL, PRIMARY KEY (account_key, key));
    `);
  }

  static open(dataDir: string | null): Store {
    if (dataDir === null) return new Store(':memory:');
    mkdirSync(dataDir, { recursive: true });
    return new Store(join(dataDir, 'email-sim.sqlite'));
  }

  close(): void {
    this.db.close();
  }

  upsertAccount(apiKey: string): Account {
    this.db.prepare('INSERT OR IGNORE INTO accounts (api_key) VALUES (?)').run(apiKey);
    return this.getAccount(apiKey) as Account;
  }

  getAccount(apiKey: string): Account | null {
    const row = this.db.prepare('SELECT * FROM accounts WHERE api_key = ?').get(apiKey) as
      Row | undefined;
    return row
      ? { apiKey: String(row.api_key), faults: JSON.parse(String(row.faults)) as Faults }
      : null;
  }

  listAccounts(): string[] {
    return (this.db.prepare('SELECT api_key FROM accounts ORDER BY api_key').all() as Row[]).map(
      (r) => String(r.api_key),
    );
  }

  setFaults(apiKey: string, faults: Faults): void {
    this.db
      .prepare('UPDATE accounts SET faults = ? WHERE api_key = ?')
      .run(JSON.stringify(faults), apiKey);
  }

  reset(apiKey: string): void {
    this.db.prepare('DELETE FROM messages WHERE account_key = ?').run(apiKey);
    this.db.prepare('DELETE FROM idempotency WHERE account_key = ?').run(apiKey);
    this.setFaults(apiKey, {});
  }

  getIdempotent(apiKey: string, key: string) {
    const row = this.db
      .prepare('SELECT * FROM idempotency WHERE account_key = ? AND key = ?')
      .get(apiKey, key) as Row | undefined;
    return row
      ? {
          requestHash: String(row.request_hash),
          statusCode: Number(row.status_code),
          response: JSON.parse(String(row.response)) as unknown,
        }
      : null;
  }

  saveIdempotent(
    apiKey: string,
    key: string,
    requestHash: string,
    statusCode: number,
    response: unknown,
  ) {
    this.db
      .prepare(
        'INSERT OR IGNORE INTO idempotency (account_key, key, request_hash, status_code, response) VALUES (?, ?, ?, ?, ?)',
      )
      .run(apiKey, key, requestHash, statusCode, JSON.stringify(response));
  }

  insertMessage(message: Message): void {
    this.db
      .prepare(
        'INSERT INTO messages (id, account_key, idempotency_key, sender, recipient, subject, html, text, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        message.id,
        message.accountKey,
        message.idempotencyKey,
        message.from,
        message.to,
        message.subject,
        message.html,
        message.text,
        message.createdAt,
      );
  }

  listMessages(apiKey: string, to?: string): Message[] {
    const rows = (
      to
        ? this.db
            .prepare(
              'SELECT * FROM messages WHERE account_key = ? AND recipient = ? ORDER BY created_at DESC, rowid DESC',
            )
            .all(apiKey, to)
        : this.db
            .prepare(
              'SELECT * FROM messages WHERE account_key = ? ORDER BY created_at DESC, rowid DESC',
            )
            .all(apiKey)
    ) as Row[];
    return rows.map(toMessage);
  }

  getMessage(id: string): Message | null {
    const row = this.db.prepare('SELECT * FROM messages WHERE id = ?').get(id) as Row | undefined;
    return row ? toMessage(row) : null;
  }
}

function toMessage(row: Row): Message {
  return {
    id: String(row.id),
    accountKey: String(row.account_key),
    idempotencyKey: asText(row.idempotency_key),
    from: String(row.sender),
    to: String(row.recipient),
    subject: String(row.subject),
    html: String(row.html),
    text: asText(row.text),
    createdAt: Number(row.created_at),
  };
}
