// Worker: the outbox relay survives a crash between publishing and recording (tab 5, section 5).
// A file of its own: the relay is driven by hand here, with no polling loop running.
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  FX,
  type Stack,
  emailSim,
  notification,
  one,
  paidOrder,
  startStack,
  waitFor,
} from './support/stack.js';

let manual: Stack;

beforeAll(async () => {
  manual = await startStack({ relayLoop: false });
  await manual.reset();
});
afterAll(async () => {
  await manual.close();
});

describe('outbox relay', () => {
  it('an event is published after a relay crash and restart, and exactly one email is sent', async () => {
    let crashes = 1;
    manual.hooks.crashAfterOutboxEnqueue = () => crashes-- > 0;
    const { order } = await paidOrder(manual, FX.gb, [{ productId: 'fx_mug', quantity: 1 }]);
    await expect(manual.worker.relayOnce()).rejects.toThrow('simulated relay crash');
    expect(await one(manual, sql`SELECT published_at FROM outbox_events`)).toEqual({
      published_at: null,
    });
    // The relay restarts and publishes the event again.
    expect(await manual.worker.relayOnce()).toBe(1);
    expect(await manual.worker.relayOnce()).toBe(0);
    await waitFor(
      'email sent',
      async () => (await notification(manual, order.id))?.status === 'sent',
    );
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(await emailSim(manual).messages()).toHaveLength(1);
  });
});
