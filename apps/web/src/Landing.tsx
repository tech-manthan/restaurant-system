import { Link, Navigate } from "react-router-dom";
import { useSession } from "./session";

export function Landing() {
  const { me, loading } = useSession();
  if (!loading && me) return <Navigate to={me.user.role === "kitchen" ? "/kitchen" : "/app"} replace />;
  return (
    <div className="auth-wrap">
      <div className="auth-card stack" style={{ textAlign: "center" }}>
                <div style={{ width: 56, height: 56, borderRadius: 14, background: "var(--brand)", color: "#fff", display: "grid", placeItems: "center", fontWeight: 700, fontSize: 24, margin: "0 auto" }}>P</div>
        <div style={{ fontWeight: 700, fontSize: 20 }}>Parosa</div>
        <h1>Run your restaurant from one place</h1>
        <p className="muted">QR menu ordering, POS billing, a live kitchen screen, UPI and card payments, and GST invoices.</p>
        <div className="row" style={{ justifyContent: "center" }}>
          <Link className="btn primary lg" to="/signup">Set up your restaurant</Link>
          <Link className="btn lg" to="/login">Staff sign in</Link>
        </div>
      </div>
    </div>
  );
}
