// Library entry for the worker process (`@fena/api/lib`): the same codebase as the API, run as a
// separate process (tab 3). Exposes the database, queues, providers and job processors.
export { createDatabase, type Database, type DatabaseHandle } from './db/client.js';
export {
  BullJobQueue,
  JOBS,
  NOTIFICATION_JOBS,
  NOTIFICATIONS_QUEUE,
  NotificationQueue,
  ORDERS_QUEUE,
  type JobQueue,
} from './infra/queue.js';
export {
  HttpPaymentProvider,
  ProviderError,
  type PaymentProvider,
} from './providers/payment-provider.js';
export {
  EmailProviderError,
  HttpEmailProvider,
  type EmailProvider,
} from './providers/email-provider.js';
export {
  RetryableEmailError,
  renderConfirmationEmail,
  sendConfirmationEmail,
  type EmailJobDeps,
} from './jobs/email.js';
export { relayOutbox, type RelayDeps } from './jobs/relay.js';
export {
  runCancelIntent,
  runExpireOrder,
  runProcessRefund,
  runReconcile,
  sweepExpiredOrders,
  type OrderJobDeps,
} from './jobs/orders.js';
