import { LoaderCircle } from 'lucide-react'
import { Navigate, Outlet, createBrowserRouter, useLocation } from 'react-router'
import { AppLayout } from '@/components/app-layout'
import { EmptyState } from '@/components/states'
import { Button } from '@/components/ui/button'
import { useLoginHints, useMe } from '@/lib/queries'
import { BatchDetailPage } from '@/pages/batch-detail'
import { BatchesPage } from '@/pages/batches'
import { CostFormPage } from '@/pages/cost-form'
import { GroupCostsPage } from '@/pages/group-costs'
import { CustomerDetailPage } from '@/pages/customer-detail'
import { CustomersPage } from '@/pages/customers'
import { ExpenseFormPage } from '@/pages/expense-form'
import { FinancePage } from '@/pages/finance'
import { GroupDetailPage } from '@/pages/group-detail'
import { GroupFormPage } from '@/pages/group-form'
import { GroupsPage } from '@/pages/groups'
import { HiddenPage, LoginPage } from '@/pages/login'
import { OrderDetailPage } from '@/pages/order-detail'
import { OrderFormPage } from '@/pages/order-form'
import { OrderShipPage } from '@/pages/order-ship'
import { GhnSettingsPage } from '@/pages/ghn-settings'
import { OrdersPage } from '@/pages/orders'
import { ReportsPage } from '@/pages/reports'
import { TrackPage } from '@/pages/track'
import { WholesalePage } from '@/pages/wholesale'
import { WholesaleFormPage } from '@/pages/wholesale-form'
import { WholesalePortalPage } from '@/pages/wholesale-portal'
import { Link } from 'react-router'

function RequireAuth() {
  const { data: me, isPending } = useMe()
  const hints = useLoginHints()
  const location = useLocation()
  if (isPending || (!me && hints.isPending)) {
    return (
      <div className="flex min-h-dvh items-center justify-center">
        <LoaderCircle className="size-8 animate-spin text-muted-foreground" />
      </div>
    )
  }
  // Máy chưa mở link đăng nhập bí mật: không chuyển sang /login (lộ đường dẫn), chỉ hiện trang trống.
  if (!me && hints.data && !hints.data.login_open) return <HiddenPage />
  if (!me) return <Navigate to={`/login?next=${encodeURIComponent(location.pathname + location.search)}`} replace />
  return <Outlet />
}

function NotFound() {
  return (
    <div className="pt-10">
      <EmptyState
        title="Không tìm thấy trang"
        action={
          <Button asChild>
            <Link to="/groups">Về trang chủ</Link>
          </Button>
        }
      />
    </div>
  )
}

export const router = createBrowserRouter([
  { path: '/login', element: <LoginPage /> },
  // Trang công khai cho khách: không cần đăng nhập.
  { path: '/t/:token', element: <TrackPage /> },
  // Trang đặt hàng của khách sỉ: link riêng + mã PIN, không dùng đăng nhập của shop.
  { path: '/si/:token', element: <WholesalePortalPage /> },
  {
    element: <RequireAuth />,
    children: [
      {
        element: <AppLayout />,
        children: [
          { index: true, element: <Navigate to="/groups" replace /> },
          { path: 'groups', element: <GroupsPage /> },
          { path: 'groups/new', element: <GroupFormPage /> },
          { path: 'groups/:id', element: <GroupDetailPage /> },
          { path: 'groups/:id/edit', element: <GroupFormPage /> },
          { path: 'groups/:id/costs', element: <GroupCostsPage /> },
          { path: 'groups/:id/costs/new', element: <CostFormPage /> },
          { path: 'groups/:id/costs/:costId/edit', element: <CostFormPage /> },
          { path: 'orders', element: <OrdersPage /> },
          { path: 'orders/new', element: <OrderFormPage /> },
          { path: 'orders/:id', element: <OrderDetailPage /> },
          { path: 'orders/:id/edit', element: <OrderFormPage /> },
          { path: 'orders/:id/ship', element: <OrderShipPage /> },
          { path: 'batches', element: <BatchesPage /> },
          { path: 'batches/:id', element: <BatchDetailPage /> },
          { path: 'customers', element: <CustomersPage /> },
          { path: 'customers/:id', element: <CustomerDetailPage /> },
          { path: 'wholesale', element: <WholesalePage /> },
          { path: 'wholesale/new', element: <WholesaleFormPage /> },
          { path: 'wholesale/:id/edit', element: <WholesaleFormPage /> },
          { path: 'reports', element: <ReportsPage /> },
          { path: 'finance', element: <FinancePage /> },
          { path: 'finance/expenses/new', element: <ExpenseFormPage /> },
          { path: 'finance/expenses/:id/edit', element: <ExpenseFormPage /> },
          { path: 'settings/ghn', element: <GhnSettingsPage /> },
          { path: '*', element: <NotFound /> },
        ],
      },
    ],
  },
])
