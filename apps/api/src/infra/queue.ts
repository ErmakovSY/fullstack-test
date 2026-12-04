// Jobs the API hands to the worker through BullMQ on redis-queue. Job ids make adds idempotent
// (an order's expiry job is never duplicated). The worker (step B6) consumes the same queue.
import { Queue } from 'bullmq';

export const ORDERS_QUEUE = 'orders';

export const JOBS = {
  expireOrder: 'expire-order',
  cancelIntent: 'cancel-intent',
  processRefund: 'process-refund',
} as const;

export interface JobQueue {
  /** Delayed expiry job, jobId = orderId. */
  expireOrder(orderId: string, delayMs: number): Promise<void>;
  /** Cancel the provider checkout of an attempt after its order expired. */
  cancelIntent(attemptId: string): Promise<void>;
  /** Call the provider's refund API for a pending refund. */
  processRefund(refundId: string): Promise<void>;
  ping(): Promise<boolean>;
  close(): Promise<void>;
}

const retrying = {
  attempts: 8,
  backoff: { type: 'exponential', delay: 1_000 },
  removeOnComplete: 1_000,
  removeOnFail: 5_000,
};

export class BullJobQueue implements JobQueue {
  readonly queue: Queue;

  constructor(url: string, prefix: string) {
    this.queue = new Queue(ORDERS_QUEUE, {
      prefix,
      connection: { url, maxRetriesPerRequest: null, enableOfflineQueue: false },
    });
    this.queue.on('error', () => undefined);
  }

  async expireOrder(orderId: string, delayMs: number): Promise<void> {
    await this.queue.add(
      JOBS.expireOrder,
      { orderId },
      { jobId: orderId, delay: Math.max(0, delayMs), ...retrying },
    );
  }

  async cancelIntent(attemptId: string): Promise<void> {
    await this.queue.add(
      JOBS.cancelIntent,
      { attemptId },
      { jobId: `cancel-intent-${attemptId}`, ...retrying },
    );
  }

  async processRefund(refundId: string): Promise<void> {
    await this.queue.add(
      JOBS.processRefund,
      { refundId },
      { jobId: `refund-${refundId}`, ...retrying },
    );
  }

  async ping(): Promise<boolean> {
    try {
      // Any cheap command proves the queue's Redis is reachable.
      await Promise.race([
        this.queue.getJobCounts('waiting'),
        new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 1_000)),
      ]);
      return true;
    } catch {
      return false;
    }
  }

  async close(): Promise<void> {
    await this.queue.close();
  }
}

export const NOTIFICATIONS_QUEUE = 'notifications';
export const NOTIFICATION_JOBS = { confirmationEmail: 'send-confirmation-email' } as const;

/** Confirmation emails, added by the outbox relay. jobId = order-confirmation-<orderId>. */
export class NotificationQueue {
  readonly queue: Queue;

  constructor(
    url: string,
    prefix: string,
    private readonly maxAttempts = 5,
  ) {
    this.queue = new Queue(NOTIFICATIONS_QUEUE, {
      prefix,
      connection: { url, maxRetriesPerRequest: null, enableOfflineQueue: false },
    });
    this.queue.on('error', () => undefined);
  }

  async confirmationEmail(orderId: string): Promise<void> {
    await this.queue.add(
      NOTIFICATION_JOBS.confirmationEmail,
      { orderId },
      {
        jobId: `order-confirmation-${orderId}`,
        attempts: this.maxAttempts,
        // The worker's backoff strategy honours Retry-After, else exponential.
        backoff: { type: 'custom' },
        removeOnComplete: 1_000,
        removeOnFail: 5_000,
      },
    );
  }

  async close(): Promise<void> {
    await this.queue.close();
  }
}
