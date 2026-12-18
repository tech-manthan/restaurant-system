import { Link, Navigate } from "react-router-dom";
import { useSession } from "./session";
import { ParosaWordmark } from "./components/Logo";

export function Landing() {
  const { me, loading } = useSession();
  if (!loading && me) return <Navigate to={me.user.role === "kitchen" ? "/kitchen" : "/app"} replace />;
  return (
    <div className="auth-wrap">
      <div className="auth-card stack" style={{ textAlign: "center" }}>
        <div style={{ display: "flex", justifyContent: "center" }}><ParosaWordmark size={48} /></div>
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
