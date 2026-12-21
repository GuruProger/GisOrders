import { createBrowserRouter, createRoutesFromElements, Route } from 'react-router'
import { RequireAuth } from '@/features/auth/RequireAuth'
import { AppShell } from '@/widgets/app-shell/AppShell'
import { ChatPage } from '@/pages/chat/ChatPage'
import { ChatsPage } from '@/pages/chats/ChatsPage'
import { FeedPage } from '@/pages/feed/FeedPage'
import { LoginPage } from '@/pages/login/LoginPage'
import { MapPage } from '@/pages/map/MapPage'
import { ForgotPasswordPage } from '@/pages/forgot-password/ForgotPasswordPage'
import { ResetPasswordPage } from '@/pages/reset-password/ResetPasswordPage'
import { VerifyEmailPage } from '@/pages/verify-email/VerifyEmailPage'
import { AdminDashboardPage } from '@/pages/admin/AdminDashboardPage'
import { AdminAuditPage } from '@/pages/admin/AdminAuditPage'
import { AdminOrdersPage } from '@/pages/admin/AdminOrdersPage'
import { AdminUsersPage } from '@/pages/admin/AdminUsersPage'
import { MyOrdersPage } from '@/pages/my-orders/MyOrdersPage'
import { MyProposalsPage } from '@/pages/my-proposals/MyProposalsPage'
import { NotFoundPage } from '@/pages/not-found/NotFoundPage'
import { OrderEditPage } from '@/pages/order-edit/OrderEditPage'
import { OrderPage } from '@/pages/order/OrderPage'
import { ProfilePage } from '@/pages/profile/ProfilePage'
import { RegisterPage } from '@/pages/register/RegisterPage'
import { RouteError } from './RouteError'
import { RouteTitle } from './RouteTitle'

export const router = createBrowserRouter(
  createRoutesFromElements(
    <Route errorElement={<RouteError />}>
      <Route
        path="/login"
        element={
          <RouteTitle title="Вход — GisOrders">
            <LoginPage />
          </RouteTitle>
        }
      />
      <Route
        path="/register"
        element={
          <RouteTitle title="Регистрация — GisOrders">
            <RegisterPage />
          </RouteTitle>
        }
      />
      <Route
        path="/forgot-password"
        element={
          <RouteTitle title="Восстановление пароля — GisOrders">
            <ForgotPasswordPage />
          </RouteTitle>
        }
      />
      <Route
        path="/reset-password"
        element={
          <RouteTitle title="Сброс пароля — GisOrders">
            <ResetPasswordPage />
          </RouteTitle>
        }
      />
      <Route
        path="/verify-email"
        element={
          <RouteTitle title="Подтверждение почты — GisOrders">
            <VerifyEmailPage />
          </RouteTitle>
        }
      />

      <Route element={<RequireAuth />}>
        <Route element={<AppShell />}>
          <Route path="/" element={<FeedPage />} />
          <Route path="/my/orders" element={<MyOrdersPage />} />
          <Route path="/my/proposals" element={<MyProposalsPage />} />
          <Route path="/map" element={<MapPage />} />
          <Route path="/orders/new" element={<OrderEditPage />} />
          <Route path="/orders/:id/edit" element={<OrderEditPage />} />
          <Route path="/orders/:id" element={<OrderPage />} />
          <Route path="/chats" element={<ChatsPage />} />
          <Route path="/chats/:id" element={<ChatPage />} />
          <Route path="/profile" element={<ProfilePage />} />
          <Route path="/admin" element={<AdminDashboardPage />} />
          <Route path="/admin/audit" element={<AdminAuditPage />} />
          <Route path="/admin/orders" element={<AdminOrdersPage />} />
          <Route path="/admin/users" element={<AdminUsersPage />} />
          <Route path="*" element={<NotFoundPage />} />
        </Route>
      </Route>
    </Route>,
  ),
)
