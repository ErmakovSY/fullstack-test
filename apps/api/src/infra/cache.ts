// redis-cache client. The cache is never a single point of failure: every error is logged and
// treated as a miss, and callers fall back to Postgres.
import { Redis } from 'ioredis';

export interface CacheLogger {
  warn(obj: object, msg: string): void;
}

export class Cache {
  readonly client: Redis;

  constructor(
    url: string,
    keyPrefix: string,
    private readonly log?: CacheLogger,
  ) {
    this.client = new Redis(url, {
      keyPrefix,
      // Fail fast instead of queueing commands while Redis is down.
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
      connectTimeout: 1_000,
      commandTimeout: 500,
      retryStrategy: (times) => Math.min(times * 200, 2_000),
    });
    this.client.on('error', () => undefined);
  }

  private warn(op: string, key: string, error: unknown) {
    this.log?.warn(
      { op, key, err: error instanceof Error ? error.message : String(error) },
      'cache unavailable',
    );
  }

  async get(key: string): Promise<string | null> {
    try {
      return await this.client.get(key);
    } catch (error) {
      this.warn('get', key, error);
      return null;
    }
  }

  async set(key: string, value: string, ttlSeconds: number): Promise<void> {
    try {
      await this.client.set(key, value, 'EX', Math.max(1, Math.round(ttlSeconds)));
    } catch (error) {
      this.warn('set', key, error);
    }
  }

  /** SET NX PX: a short lock. False when held by someone else or Redis is down. */
  async acquire(key: string, ttlMs: number): Promise<boolean> {
    try {
      return (await this.client.set(key, '1', 'PX', ttlMs, 'NX')) === 'OK';
    } catch (error) {
      this.warn('acquire', key, error);
      return false;
    }
  }

  async del(...keys: string[]): Promise<void> {
    try {
      if (keys.length) await this.client.del(...keys);
    } catch (error) {
      this.warn('del', keys.join(','), error);
    }
  }

  /**
   * Waits until the client is connected (at most `timeoutMs`). Commands fail fast while
   * disconnected, so the app awaits this at start-up; it never throws (Redis may be down).
   */
  async ready(timeoutMs = 2_000): Promise<boolean> {
    if (this.client.status === 'ready') return true;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.client.off('ready', onReady);
        resolve(false);
      }, timeoutMs);
      const onReady = () => {
        clearTimeout(timer);
        resolve(true);
      };
      this.client.once('ready', onReady);
    });
  }

  /** Increments a counter that expires with its window; null when Redis is unavailable. */
  async incrementWindow(key: string, windowMs: number): Promise<number | null> {
    try {
      const result = await this.client.multi().incr(key).pexpire(key, windowMs, 'NX').exec();
      const count = result?.[0]?.[1];
      return typeof count === 'number' ? count : null;
    } catch (error) {
      this.warn('incrementWindow', key, error);
      return null;
    }
  }

  async ping(): Promise<boolean> {
    try {
      return (await this.client.ping()) === 'PONG';
    } catch {
      return false;
    }
  }

  close(): Promise<void> {
    this.client.disconnect();
    return Promise.resolve();
  }
}
