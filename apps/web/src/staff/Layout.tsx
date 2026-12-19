import { useState } from "react";
import { NavLink, Outlet, useNavigate } from "react-router-dom";
import { useSession } from "../session";
import { api } from "../lib/api";
import { ROLE_LABEL } from "../lib/format";
import { ParosaMark } from "../components/Logo";
import { OfflineBar } from "../components/OfflineBar";
import { LiveToasts } from "../components/LiveToasts";
import { SoundToggle } from "../components/Toaster";

export function Layout() {
  const { me, has, can, signOut } = useSession();
  const nav = useNavigate();
  const [open, setOpen] = useState(false);
  if (!me) return null;
  const name = me.tenant.branding.displayName || me.tenant.name;
  const link = (to: string, label: string, end = false) => (
    <NavLink to={to} end={end} onClick={() => setOpen(false)} className={({ isActive }) => (isActive ? "active" : "")}>
      {label}
    </NavLink>
  );
  return (
    <div className="shell">
      <div className="mobile-top">
        <button className="btn sm" onClick={() => setOpen(!open)} aria-expanded={open} aria-label="Menu">☰</button>
        <b>{name}</b>
      </div>
      <nav className={`side ${open ? "open" : ""}`} aria-label="Main">
        <div className="brand">
          {/^https:\/\//.test(me.tenant.branding.logoUrl ?? "") ? (
            <img className="logo" src={me.tenant.branding.logoUrl} alt="" width={30} height={30} />
          ) : (
            <span className="logo">{name.slice(0, 1).toUpperCase()}</span>
          )}
          <span>{name}</span>
        </div>
        {link("/app", "Dashboard", true)}
        {has("multi_outlet") && can() && link("/app/outlets", "Outlets")}
        {has("pos") && can("manager", "cashier", "waiter") && link("/app/pos", "POS")}
        {link("/app/orders", "Orders")}
        {has("kds") && <NavLink to="/kitchen">Kitchen screen</NavLink>}
        {has("tables_waiter") && link("/app/floor", "Floor")}
        {has("reservations") && can("manager", "cashier", "waiter") && link("/app/reservations", "Reservations")}
        {has("inventory") && can("manager", "cashier", "kitchen") && link("/app/inventory", "Inventory")}
        {has("loyalty") && can("manager", "cashier", "waiter") && link("/app/guests", "Guests")}
        {has("feedback") && can("manager") && link("/app/feedback", "Feedback")}
        {has("staff_shifts") && link("/app/staff-time", "Staff time")}
        <div className="sep">Setup</div>
        {can("manager") && link("/app/menu", "Menu")}
        {can("manager") && link("/app/tables", "Tables & QR codes")}
        {has("coupons") && can("manager") && link("/app/coupons", "Coupons")}
        {has("delivery_sync") && can("manager") && link("/app/delivery", "Delivery")}
        {has("offline_billing") && can("manager") && link("/app/offline-bills", "Offline bills")}
        {has("reports") && can("manager") && link("/app/reports", "Reports")}
        {has("ai_insights") && can("manager") && link("/app/insights", "Insights")}
        {has("accounting_export") && can("manager") && link("/app/accounting", "Accounting export")}
        {has("website_builder") && can("manager") && link("/app/website", "Website")}
        {has("hardware") && can("manager") && link("/app/hardware", "Printers & hardware")}
        {can("manager") && link("/app/settings", "Settings")}
        <a href={`/r/${me.tenant.slug}`} target="_blank" rel="noreferrer">Guest menu ↗</a>
        <div className="foot">
          <div className="powered"><ParosaMark size={16} dark /> <span>Parosa</span></div>
          <div style={{ color: "#fff" }}>{me.user.name}</div>
          <div>{ROLE_LABEL[me.user.role]}</div>
          <button className="btn sm" style={{ marginTop: 8, background: "var(--dark-2)", color: "#fff", borderColor: "var(--dark-3)" }} onClick={() => { signOut(); nav("/login"); }}>
            Sign out
          </button>
          <button className="btn sm ghost" style={{ marginTop: 4, color: "#fff" }} onClick={() => {
            if (!confirm("Sign out of Parosa on every device you use, including this one?")) return;
            void api("/api/auth/sign-out-everywhere", { body: {}, quiet: true, ok: "Signed out on every device" }).catch(() => undefined).finally(() => { signOut(); nav("/login"); });
          }}>
            Sign out everywhere
          </button>
          <SoundToggle className="btn sm ghost" />
        </div>
      </nav>
      <main className="main">
        <LiveToasts />
        <OfflineBar />
        <Outlet />
      </main>
    </div>
  );
}
