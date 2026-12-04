import { useQueryClient } from '@tanstack/react-query';
import { useId, useState, type FormEvent } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { routePaths } from '../app/routePaths';
import { type StartLocationState } from '../components/RequireCustomer';
import { useSession, useSessionStore } from '../session/useSession';

/**
 * Start screen: the customer enters an email. F1 keeps it in the session store; F2 adds the
 * POST /customers/lookup check (unknown email, currency, delivery country, coupons).
 */
export function StartPage() {
  const session = useSession();
  const sessionStore = useSessionStore();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const inputId = useId();
  const [email, setEmail] = useState(session?.email ?? '');
  const [error, setError] = useState<string | null>(null);

  const from = (location.state as StartLocationState | null)?.from;

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // Emails match exactly, including letter case (tab 2, 4.1): trim only, never lower-case.
    const value = email.trim();
    if (!value) {
      setError('Please enter your email address.');
      return;
    }
    if (session?.email !== value) {
      queryClient.clear();
      sessionStore.setSession({ email: value, customer: null });
    }
    void navigate(from && from !== routePaths.start ? from : routePaths.products, {
      replace: true,
    });
  }

  return (
    <div className="mx-auto max-w-md pt-6 sm:pt-12">
      <h1 className="text-2xl font-semibold tracking-tight">Welcome</h1>
      <p className="mt-1 text-sm text-slate-600">
        Enter the email address of your customer account to browse products and manage orders.
      </p>
      <form onSubmit={onSubmit} noValidate className="mt-6 space-y-4">
        <div>
          <label htmlFor={inputId} className="block text-sm font-medium text-slate-700">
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
              setError(null);
            }}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? `${inputId}-error` : undefined}
            className="mt-1 block w-full rounded-md border border-slate-300 bg-white px-3 py-2.5 text-base shadow-sm focus:border-indigo-500 focus:ring-2 focus:ring-indigo-200 focus:outline-none"
          />
          {error && (
            <p id={`${inputId}-error`} role="alert" className="mt-1 text-sm text-red-600">
              {error}
            </p>
          )}
        </div>
        <button
          type="submit"
          className="w-full rounded-md bg-indigo-600 px-4 py-2.5 text-base font-medium text-white shadow-sm hover:bg-indigo-700 focus-visible:ring-2 focus-visible:ring-indigo-300 focus-visible:outline-none"
        >
          Continue
        </button>
      </form>
    </div>
  );
}
