import { isRouteErrorResponse, Link, useRouteError } from 'react-router';
import { toUserMessage } from '../api/errors';
import { routePaths } from '../app/routePaths';

/** Last-resort error screen for errors thrown while rendering a route. */
export function RouteErrorPage() {
  const error = useRouteError();
  const message = isRouteErrorResponse(error)
    ? error.status === 404
      ? 'This page does not exist.'
      : error.statusText
    : toUserMessage(error);

  return (
    <div className="mx-auto max-w-md px-4 py-16 text-center" role="alert">
      <h1 className="text-xl font-semibold">Something went wrong</h1>
      <p className="mt-2 text-slate-600">{message}</p>
      <Link
        to={routePaths.start}
        className="mt-6 inline-block rounded-md bg-indigo-600 px-4 py-2 text-sm font-medium text-white"
      >
        Back to start
      </Link>
    </div>
  );
}
