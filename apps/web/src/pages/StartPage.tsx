import { EmailSchema } from '@fena/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useId, useState, type FormEvent } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { useApiClient } from '../api/apiClientContext';
import { hasErrorCode, isInvalidResponse, toUserMessage } from '../api/errors';
import { ordersApi } from '../api/ordersApi';
import { routePaths } from '../app/routePaths';
import { useCartStore } from '../cart/useCart';
import { type StartLocationState } from '../components/RequireCustomer';
import { Alert } from '../components/ui/Alert';
import { ReloadPageButton } from '../components/ui/ErrorActions';
import { buttonPrimary, fieldLabel } from '../components/ui/styles';
import { useSession, useSessionStore } from '../session/useSession';

/**
 * Start screen: the customer enters an email, POST /customers/lookup checks it (exact match,
 * letter case matters) and returns the profile, currency, default delivery country and coupons,
 * which are kept in the session store. The email never goes into a URL.
 */
export function StartPage() {
  const session = useSession();
  const sessionStore = useSessionStore();
  const cartStore = useCartStore();
  const queryClient = useQueryClient();
  const client = useApiClient();
  const navigate = useNavigate();
  const location = useLocation();
  const inputId = useId();
  const [email, setEmail] = useState(session?.email ?? '');
  const [formError, setFormError] = useState<string | null>(null);

  const from = (location.state as StartLocationState | null)?.from;

  const lookup = useMutation({
    mutationFn: (value: string) => ordersApi.lookupCustomer(client, { email: value }),
    onSuccess: (result, value) => {
      if (session?.email !== value) {
        // A different customer: drop the previous customer's cart and cached data.
        queryClient.clear();
        cartStore.reset();
      }
      sessionStore.setSession({ email: value, customer: result });
      void navigate(from && from !== routePaths.start ? from : routePaths.products, {
        replace: true,
      });
    },
  });

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // Never trimmed or lower-cased: the API matches the email exactly (tab 2, 4.1).
    if (!email) {
      setFormError('Please enter your email address.');
      return;
    }
    if (!EmailSchema.safeParse(email).success) {
      setFormError('Please enter a valid email address, without spaces.');
      return;
    }
    setFormError(null);
    lookup.mutate(email);
  }

  const lookupError = lookup.error
    ? hasErrorCode(lookup.error, 'CUSTOMER_NOT_FOUND')
      ? 'No customer has this email address. It must match exactly, including capital letters.'
      : toUserMessage(lookup.error)
    : null;
  const errorText = formError ?? lookupError;
  const errorId = `${inputId}-error`;

  return (
    <div className="mx-auto max-w-md pt-6 sm:pt-12">
      <h1 className="text-2xl font-semibold tracking-tight">Welcome</h1>
      <p className="mt-1 text-sm text-slate-600">
        Enter the email address of your customer account to browse products and manage orders.
      </p>
      <form onSubmit={onSubmit} noValidate className="mt-6 space-y-4">
        <div>
          <label htmlFor={inputId} className={fieldLabel}>
            Email address
          </label>
          <input
            id={inputId}
            type="email"
            name="email"
            autoComplete="email"
            inputMode="email"
            autoCapitalize="none"
            spellCheck={false}
            value={email}
            onChange={(e) => {
              setEmail(e.target.value);
              setFormError(null);
              lookup.reset();
            }}
            aria-invalid={errorText ? true : undefined}
            aria-describedby={errorText ? errorId : undefined}
            className="mt-1 block w-full rounded-md border border-slate-300 bg-white px-3 py-2.5 text-base shadow-sm focus:border-indigo-500 focus:ring-2 focus:ring-indigo-200 focus:outline-none"
          />
        </div>
        {errorText && (
          <div id={errorId}>
            <Alert
              tone="danger"
              action={!formError && isInvalidResponse(lookup.error) && <ReloadPageButton />}
            >
              {errorText}
            </Alert>
          </div>
        )}
        <button type="submit" className={`${buttonPrimary} w-full`} disabled={lookup.isPending}>
          {lookup.isPending ? 'Checking…' : 'Continue'}
        </button>
      </form>
    </div>
  );
}
