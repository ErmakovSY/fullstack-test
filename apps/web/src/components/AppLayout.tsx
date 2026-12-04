import { useQueryClient } from '@tanstack/react-query';
import { Link, NavLink, Outlet, useNavigate } from 'react-router';
import { routePaths } from '../app/routePaths';
import { cartItemCount } from '../cart/cartStore';
import { useCart, useCartStore } from '../cart/useCart';
import { useSession, useSessionStore } from '../session/useSession';
import { NavIcon, type NavIconName } from './NavIcon';

interface NavItem {
  to: string;
  label: string;
  icon: NavIconName;
}

const NAV_ITEMS: NavItem[] = [
  { to: routePaths.products, label: 'Products', icon: 'products' },
  { to: routePaths.cart, label: 'Cart', icon: 'cart' },
  { to: routePaths.orders, label: 'Orders', icon: 'orders' },
];

/**
 * Mobile-first shell: a compact header, a bottom tab bar on phones, and the same links inline in
 * the header from the md breakpoint up. Navigation only shows once a customer is selected.
 */
export function AppLayout() {
  const session = useSession();
  const sessionStore = useSessionStore();
  const cartStore = useCartStore();
  const itemCount = cartItemCount(useCart());
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const signedIn = Boolean(session?.customer);

  function switchCustomer() {
    sessionStore.clear();
    cartStore.reset();
    // Never show one customer's cached orders to the next one.
    queryClient.clear();
    void navigate(routePaths.start);
  }

  return (
    <div className="flex min-h-dvh flex-col">
      <header className="sticky top-0 z-20 border-b border-slate-200 bg-white/95 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-5xl items-center gap-4 px-4">
          <Link
            to={signedIn ? routePaths.products : routePaths.start}
            className="text-lg font-semibold tracking-tight text-slate-900"
          >
            Fena<span className="text-indigo-600"> Orders</span>
          </Link>

          {signedIn && session && (
            <nav aria-label="Main" className="ml-4 hidden gap-1 md:flex">
              {NAV_ITEMS.map((item) => (
                <NavLink
                  key={item.to}
                  to={item.to}
                  className={({ isActive }) =>
                    `rounded-md px-3 py-2 text-sm font-medium ${
                      isActive
                        ? 'bg-indigo-50 text-indigo-700'
                        : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                    }`
                  }
                >
                  {item.label}
                  {item.icon === 'cart' && itemCount > 0 && <CountBadge count={itemCount} />}
                </NavLink>
              ))}
            </nav>
          )}

          {signedIn && session && (
            <div className="ml-auto flex min-w-0 items-center gap-2">
              <span
                className="hidden max-w-[14rem] truncate text-sm text-slate-600 sm:inline"
                title={session.email}
                data-testid="session-email"
              >
                {session.email}
              </span>
              <button
                type="button"
                onClick={switchCustomer}
                className="shrink-0 rounded-md border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-100"
              >
                Switch customer
              </button>
            </div>
          )}
        </div>
      </header>

      <main
        className={`mx-auto w-full max-w-5xl flex-1 px-4 py-6 ${signedIn ? 'pb-24 md:pb-8' : ''}`}
      >
        <Outlet />
      </main>

      {signedIn && session && (
        <nav
          aria-label="Main mobile"
          className="fixed inset-x-0 bottom-0 z-20 border-t border-slate-200 bg-white pb-[env(safe-area-inset-bottom)] md:hidden"
        >
          <ul className="mx-auto grid max-w-md grid-cols-3">
            {NAV_ITEMS.map((item) => (
              <li key={item.to}>
                <NavLink
                  to={item.to}
                  className={({ isActive }) =>
                    `flex min-h-14 flex-col items-center justify-center gap-0.5 text-xs font-medium ${
                      isActive ? 'text-indigo-700' : 'text-slate-500'
                    }`
                  }
                >
                  <span className="relative">
                    <NavIcon name={item.icon} />
                    {item.icon === 'cart' && itemCount > 0 && (
                      <span className="absolute -top-1.5 -right-2.5">
                        <CountBadge count={itemCount} />
                      </span>
                    )}
                  </span>
                  {item.label}
                </NavLink>
              </li>
            ))}
          </ul>
        </nav>
      )}
    </div>
  );
}

function CountBadge({ count }: { count: number }) {
  return (
    <span
      className="ml-1 inline-flex min-w-5 items-center justify-center rounded-full bg-indigo-600 px-1.5 text-[11px] leading-5 font-semibold text-white"
      aria-label={`${count} ${count === 1 ? 'item' : 'items'} in cart`}
    >
      {count > 99 ? '99+' : count}
    </span>
  );
}
