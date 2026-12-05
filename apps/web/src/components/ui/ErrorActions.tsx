import { isInvalidResponse, toUserMessage } from '../../api/errors';
import { Alert } from './Alert';
import { buttonSecondary } from './styles';

/** Reloads the page, which loads the current bundle (and its view of the API contract). */
export function ReloadPageButton() {
  return (
    <button type="button" className={buttonSecondary} onClick={() => window.location.reload()}>
      Reload page
    </button>
  );
}

/**
 * The action for a failed call: "Try again" runs `onRetry`; an answer that does not match the
 * contract (INVALID_RESPONSE) would fail the same way again, so it offers "Reload page" instead.
 */
export function RetryButton({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  if (isInvalidResponse(error)) return <ReloadPageButton />;
  return (
    <button type="button" className={buttonSecondary} onClick={onRetry}>
      Try again
    </button>
  );
}

/** A failed call's message, with "Reload page" when the answer did not match the contract. */
export function ErrorAlert({ error }: { error: unknown }) {
  return (
    <Alert tone="danger" action={isInvalidResponse(error) && <ReloadPageButton />}>
      {toUserMessage(error)}
    </Alert>
  );
}
