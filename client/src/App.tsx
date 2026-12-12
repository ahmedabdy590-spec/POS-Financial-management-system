import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { Layout, ProtectedRoute } from './components/Layout';
import { AuthProvider } from './context/AuthContext';
import { AccountingPage } from './pages/AccountingPage';
import { AuditPage } from './pages/AuditPage';
import { CashSessionPage } from './pages/CashSessionPage';
import { CustomersPage } from './pages/CustomersPage';
import { DashboardPage } from './pages/DashboardPage';
import { ExpensesPage } from './pages/ExpensesPage';
import { LoginPage } from './pages/LoginPage';
import { PosPage } from './pages/PosPage';
import { ProductsPage } from './pages/ProductsPage';
import { PromotionsPage } from './pages/PromotionsPage';
import { PurchasingPage } from './pages/PurchasingPage';
import { SalesPage } from './pages/SalesPage';
import { UsersPage } from './pages/UsersPage';

export default function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/register" element={<LoginPage mode="register" />} />
          <Route element={<ProtectedRoute />}>
            <Route element={<Layout />}>
              <Route index element={<DashboardPage />} />
              <Route path="pos" element={<PosPage />} />
              <Route path="sales" element={<SalesPage />} />
              <Route path="cash" element={<CashSessionPage />} />
              <Route path="products" element={<ProductsPage />} />
              <Route path="customers" element={<CustomersPage />} />
              <Route element={<ProtectedRoute roles={['OWNER', 'MANAGER']} />}>
                <Route path="purchasing" element={<PurchasingPage />} />
                <Route path="promotions" element={<PromotionsPage />} />
                <Route path="expenses" element={<ExpensesPage />} />
                <Route path="accounting" element={<AccountingPage />} />
              </Route>
              <Route element={<ProtectedRoute roles={['OWNER']} />}>
                <Route path="users" element={<UsersPage />} />
                <Route path="audit" element={<AuditPage />} />
              </Route>
            </Route>
          </Route>
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </AuthProvider>
  );
}
