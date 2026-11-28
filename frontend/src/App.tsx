import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom'
import { AppProvider, useApp } from './context/AppContext'
import AuthModal from './components/AuthModal'
import PublicLayout from './layouts/PublicLayout'
import ManageLayout from './layouts/ManageLayout'
import HomePage from './pages/HomePage'
import FoodTruckPage from './pages/FoodTruckPage'
import RegisterFoodTruckPage from './pages/RegisterFoodTruckPage'
import ClientHomePage from './pages/client/ClientHomePage'
import CartPage from './pages/client/CartPage'
import CheckoutPage from './pages/client/CheckoutPage'
import OrderTrackingPage from './pages/client/OrderTrackingPage'
import FavoritesPage from './pages/client/FavoritesPage'
import ClientOrdersPage from './pages/client/ClientOrdersPage'
import ClientProfilePage from './pages/client/ClientProfilePage'
import FeedbackPage from './pages/client/FeedbackPage'
import DashboardPage from './pages/manage/DashboardPage'
import OrdersManagePage from './pages/manage/OrdersManagePage'
import ProductsPage from './pages/manage/ProductsPage'
import InventoryPage from './pages/manage/InventoryPage'
import RestockingPage from './pages/manage/RestockingPage'
import PromotionsPage from './pages/manage/PromotionsPage'
import CustomersPage from './pages/manage/CustomersPage'
import HistoryPage from './pages/manage/HistoryPage'
import SettingsPage from './pages/manage/SettingsPage'
import PlanManagePage from './pages/manage/PlanManagePage'
import LotsPage from './pages/manage/LotsPage'
import WastePage from './pages/manage/WastePage'
import AnalyticsPage from './pages/manage/AnalyticsPage'
import ForecastingPage from './pages/manage/ForecastingPage'
import PlansPage from './pages/PlansPage'
import ResetPasswordPage from './pages/ResetPasswordPage'
import Toast from './components/Toast'

function Loading() {
  return (
    <div className="min-h-screen flex items-center justify-center" style={{ background: 'var(--bg)' }}>
      <div className="w-8 h-8 rounded-full border-2 animate-spin" style={{ borderColor: 'var(--border)', borderTopColor: 'var(--primary)' }} />
    </div>
  )
}

function RequireClient({ children }: { children: React.ReactNode }) {
  const { currentUser, ready } = useApp()
  if (!ready) return <Loading />
  if (!currentUser) return <Navigate to="/" replace />
  if (currentUser.type !== 'client') return <Navigate to="/manage" replace />
  return <>{children}</>
}

function RequireOwner({ children }: { children: React.ReactNode }) {
  const { currentUser, ready } = useApp()
  if (!ready) return <Loading />
  if (!currentUser) return <Navigate to="/" replace />
  if (currentUser.type !== 'owner') return <Navigate to="/client" replace />
  return <>{children}</>
}

/** Atendente/Cozinha só acessa o painel e os pedidos (RBAC espelhado do backend). */
function RequireManager({ children }: { children: React.ReactNode }) {
  const { currentUser } = useApp()
  if (currentUser?.role === 'attendant') return <Navigate to="/manage/orders" replace />
  return <>{children}</>
}

function AppRoutes() {
  return (
    <>
      <AuthModal />
      <Toast />
      <Routes>
        {/* Public */}
        <Route element={<PublicLayout />}>
          <Route path="/" element={<HomePage />} />
          <Route path="/food-trucks" element={<HomePage />} />
          <Route path="/food-truck/:id" element={<FoodTruckPage />} />
          <Route path="/food-truck/plans" element={<PlansPage />} />
          <Route path="/register/food-truck" element={<RegisterFoodTruckPage />} />
          <Route path="/reset-password" element={<ResetPasswordPage />} />
        </Route>

        {/* Client */}
        <Route path="/client" element={<RequireClient><PublicLayout /></RequireClient>}>
          <Route index element={<ClientHomePage />} />
          <Route path="cart" element={<CartPage />} />
          <Route path="checkout" element={<CheckoutPage />} />
          <Route path="order/:id" element={<OrderTrackingPage />} />
          <Route path="orders" element={<ClientOrdersPage />} />
          <Route path="favorites" element={<FavoritesPage />} />
          <Route path="profile" element={<ClientProfilePage />} />
          <Route path="feedback" element={<FeedbackPage />} />
        </Route>

        {/* Management */}
        <Route path="/manage" element={<RequireOwner><ManageLayout /></RequireOwner>}>
          <Route index element={<DashboardPage />} />
          <Route path="orders" element={<OrdersManagePage />} />
          <Route path="products" element={<RequireManager><ProductsPage /></RequireManager>} />
          <Route path="inventory" element={<RequireManager><InventoryPage /></RequireManager>} />
          <Route path="restocking" element={<RequireManager><RestockingPage /></RequireManager>} />
          <Route path="lots" element={<RequireManager><LotsPage /></RequireManager>} />
          <Route path="promotions" element={<RequireManager><PromotionsPage /></RequireManager>} />
          <Route path="customers" element={<RequireManager><CustomersPage /></RequireManager>} />
          <Route path="history" element={<RequireManager><HistoryPage /></RequireManager>} />
          <Route path="settings" element={<RequireManager><SettingsPage /></RequireManager>} />
          <Route path="waste" element={<RequireManager><WastePage /></RequireManager>} />
          <Route path="analytics" element={<RequireManager><AnalyticsPage /></RequireManager>} />
          <Route path="forecasting" element={<RequireManager><ForecastingPage /></RequireManager>} />
          <Route path="plans" element={<RequireManager><PlanManagePage /></RequireManager>} />
        </Route>

        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </>
  )
}

export default function App() {
  return (
    <AppProvider>
      <BrowserRouter>
        <AppRoutes />
      </BrowserRouter>
    </AppProvider>
  )
}
