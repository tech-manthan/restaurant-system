import { FloorPage } from "./staff/Floor";
import { ReservationsPage } from "./staff/Reservations";
import { BookTable, BookingStatus, WaitlistStatus } from "./guest/Booking";
import { Navigate, Route, Routes } from "react-router-dom";
import { SessionProvider, useSession } from "./session";
import { Loading } from "./components/ui";
import { Login, Signup } from "./staff/Auth";
import { Layout } from "./staff/Layout";
import { Dashboard } from "./staff/Dashboard";
import { MenuPage } from "./staff/Menu";
import { TablesPage } from "./staff/Tables";
import { OrdersPage } from "./staff/Orders";
import { PosPage } from "./staff/Pos";
import { KitchenPage } from "./staff/Kitchen";
import { Toaster } from "./components/Toaster";
import { ReportsPage } from "./staff/Reports";
import { InventoryPage } from "./staff/Inventory";
import { SettingsPage } from "./staff/Settings";
import { StaffInvoicePage } from "./staff/InvoicePage";
import { GuestMenu } from "./guest/GuestMenu";
import { SitePage } from "./guest/Site";
import { GuestOrder } from "./guest/GuestOrder";
import { GuestInvoice } from "./guest/GuestInvoice";
import { Landing } from "./Landing";
import { AppHome } from "./guest/AppHome";
import { FLAVOR } from "./lib/server";
import type { ReactNode } from "react";

function RequireStaff({ children }: { children: ReactNode }) {
  const { me, loading } = useSession();
  if (loading) return <Loading />;
  if (!me) return <Navigate to="/login" replace />;
  return <>{children}</>;
}

import { CouponsPage } from "./staff/Coupons";
import { DeliveryPage } from "./staff/Delivery";
import { OfflineReviewPage } from "./staff/OfflineReview";
import { OutletsPage } from "./staff/Outlets";
import { InsightsPage } from "./staff/Insights";
import { HardwarePage } from "./staff/Hardware";
import { AccountingPage } from "./staff/Accounting";
import { WebsitePage } from "./staff/Website";
import { CustomersPage } from "./staff/Customers";
import { FeedbackPage } from "./staff/Feedback";
import { StaffTimePage } from "./staff/StaffTime";
export function App() {
  return (
    <>
    <Toaster />
    <Routes>
      {/* guest-facing pages: no staff session needed */}
      <Route path="/s/:slug" element={<SitePage />} />
      <Route path="/r/:slug" element={<GuestMenu />} />
      <Route path="/r/:slug/t/:tableToken" element={<GuestMenu />} />
      <Route path="/o/:token" element={<GuestOrder />} />
      <Route path="/o/:token/invoice" element={<GuestInvoice />} />
      <Route path="/r/:slug/book" element={<BookTable />} />
      <Route path="/b/:token" element={<BookingStatus />} />
      <Route path="/w/:token" element={<WaitlistStatus />} />
      <Route
        path="*"
        element={
          <SessionProvider>
            <Routes>
              <Route path="/" element={FLAVOR === "guest" ? <AppHome /> : FLAVOR === "web" ? <Landing /> : <Navigate to="/app" replace />} />
              <Route path="/login" element={<Login />} />
              <Route path="/signup" element={<Signup />} />
              <Route path="/kitchen" element={<RequireStaff><KitchenPage /></RequireStaff>} />
              <Route path="/app/invoices/:id" element={<RequireStaff><StaffInvoicePage /></RequireStaff>} />
              <Route path="/app" element={<RequireStaff><Layout /></RequireStaff>}>
                <Route index element={<Dashboard />} />
                <Route path="pos" element={<PosPage />} />
                <Route path="orders" element={<OrdersPage />} />
                <Route path="menu" element={<MenuPage />} />
                <Route path="tables" element={<TablesPage />} />
                <Route path="inventory" element={<InventoryPage />} />
                <Route path="floor" element={<FloorPage />} />
                <Route path="reservations" element={<ReservationsPage />} />
                <Route path="reports" element={<ReportsPage />} />
                <Route path="coupons" element={<CouponsPage />} />
                <Route path="delivery" element={<DeliveryPage />} />
                <Route path="offline-bills" element={<OfflineReviewPage />} />
                <Route path="outlets" element={<OutletsPage />} />
                <Route path="insights" element={<InsightsPage />} />
                <Route path="hardware" element={<HardwarePage />} />
                <Route path="accounting" element={<AccountingPage />} />
                <Route path="website" element={<WebsitePage />} />
                <Route path="guests" element={<CustomersPage />} />
                <Route path="feedback" element={<FeedbackPage />} />
                <Route path="staff-time" element={<StaffTimePage />} />
                <Route path="settings" element={<SettingsPage />} />
              </Route>
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </SessionProvider>
        }
      />
    </Routes>
    </>
  );
}
