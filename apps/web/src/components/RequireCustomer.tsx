import { Navigate, Outlet, useLocation } from 'react-router';
import { routePaths } from '../app/routePaths';
import { useSession } from '../session/useSession';

export interface StartLocationState {
  /** Where to go after the customer has entered an email. */
  from?: string;
}

/** Sends visitors without a customer session to the start screen, then back where they were. */
export function RequireCustomer() {
  const session = useSession();
  const location = useLocation();
  if (!session) {
    const state: StartLocationState = { from: `${location.pathname}${location.search}` };
    return <Navigate to={routePaths.start} replace state={state} />;
  }
  return <Outlet />;
}
