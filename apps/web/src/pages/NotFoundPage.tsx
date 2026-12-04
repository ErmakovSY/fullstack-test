import { Link } from 'react-router';
import { routePaths } from '../app/routePaths';

export function NotFoundPage() {
  return (
    <div className="mx-auto max-w-md py-16 text-center">
      <h1 className="text-xl font-semibold">Page not found</h1>
      <p className="mt-2 text-slate-600">This page does not exist.</p>
      <Link
        to={routePaths.start}
        className="mt-6 inline-block rounded-md bg-indigo-600 px-4 py-2 text-sm font-medium text-white"
      >
        Back to start
      </Link>
    </div>
  );
}
