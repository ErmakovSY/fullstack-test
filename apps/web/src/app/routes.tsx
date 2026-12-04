import { type RouteObject } from 'react-router';
import { AppLayout } from '../components/AppLayout';
import { RequireCustomer } from '../components/RequireCustomer';
import { RouteErrorPage } from '../components/RouteErrorPage';
import { CartPage } from '../pages/CartPage';
import { NotFoundPage } from '../pages/NotFoundPage';
import { OrderDetailPage } from '../pages/OrderDetailPage';
import { OrdersPage } from '../pages/OrdersPage';
import { ProductsPage } from '../pages/ProductsPage';
import { StartPage } from '../pages/StartPage';

/**
 * Route table, shared by the browser router (main.tsx) and the memory router in tests.
 * Everything except the start screen needs a customer in the session.
 */
export const appRoutes: RouteObject[] = [
  {
    element: <AppLayout />,
    errorElement: <RouteErrorPage />,
    children: [
      { index: true, element: <StartPage /> },
      {
        element: <RequireCustomer />,
        children: [
          { path: 'products', element: <ProductsPage /> },
          { path: 'cart', element: <CartPage /> },
          { path: 'orders', element: <OrdersPage /> },
          { path: 'orders/:orderId', element: <OrderDetailPage /> },
        ],
      },
      { path: '*', element: <NotFoundPage /> },
    ],
  },
];
