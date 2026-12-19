import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api } from "../lib/api";
import { DEFAULT_SERVER, isApp, normaliseServer, serverBase, setServerBase } from "../lib/server";
import { useSession } from "../session";
import { Field } from "../components/ui";
import { ParosaWordmark } from "../components/Logo";

export function Login() {
  const { signIn } = useSession();
  const nav = useNavigate();
  const [slug, setSlug] = useState(localStorage.getItem("rs.slug") ?? "");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [server, setServer] = useState(serverBase() === DEFAULT_SERVER ? "" : serverBase());

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (isApp) {
        // staff apps can use the restaurant's own server, even on its local network
        const s = server.trim() ? normaliseServer(server, { allowLocalHttp: true }) : DEFAULT_SERVER;
        if (s === null) throw new Error("Use the server's address, like https://pos.myrestaurant.in or http://192.168.1.10:8080");
        setServerBase(s);
        await api("/api/meta", { auth: false }).catch(() => {
          throw new Error("Couldn't reach that server. Check the address and the internet connection.");
        });
      }
      const r = await api<{ token: string; tenantSlug: string }>("/api/auth/login", { body: { slug: slug.trim(), email: email.trim(), password }, auth: false, quiet: true });
      localStorage.setItem("rs.slug", r.tenantSlug);
      await signIn(r.token);
      nav("/");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth-wrap">
      <form className="card pad stack auth-card" onSubmit={submit}>
        <ParosaWordmark size={32} />
        <h1>Staff sign in</h1>
        {error && <div className="error" role="alert">{error}</div>}
        {isApp && (
          <Field label="Server" hint={DEFAULT_SERVER ? "Leave empty for the Parosa cloud. Restaurants on their own server enter its address." : "Your restaurant's Parosa server address."}>
            <input className="input" value={server} onChange={(e) => setServer(e.target.value)} placeholder={DEFAULT_SERVER || "https://"} autoCapitalize="none" inputMode="url" />
          </Field>
        )}
        <Field label="Restaurant address" hint="The short name in your restaurant's link, like spice-route">
          <input className="input" value={slug} onChange={(e) => setSlug(e.target.value.toLowerCase())} required autoCapitalize="none" />
        </Field>
        <Field label="Email">
          <input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="username" />
        </Field>
        <Field label="Password">
          <input className="input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} required autoComplete="current-password" />
        </Field>
        <button className="btn primary lg" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
        <div className="small muted">New here? <Link to="/signup">Set up your restaurant</Link></div>
      </form>
    </div>
  );
}

function slugify(s: string) {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
}

export function Signup() {
  const { signIn } = useSession();
  const nav = useNavigate();
  const [f, setF] = useState({ restaurantName: "", slug: "", ownerName: "", email: "", password: "" });
  const [slugTouched, setSlugTouched] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [server, setServer] = useState(serverBase() === DEFAULT_SERVER ? "" : serverBase());

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (isApp) {
        // staff apps can use the restaurant's own server, even on its local network
        const s = server.trim() ? normaliseServer(server, { allowLocalHttp: true }) : DEFAULT_SERVER;
        if (s === null) throw new Error("Use the server's address, like https://pos.myrestaurant.in or http://192.168.1.10:8080");
        setServerBase(s);
        await api("/api/meta", { auth: false }).catch(() => {
          throw new Error("Couldn't reach that server. Check the address and the internet connection.");
        });
      }
      const r = await api<{ token: string; tenantSlug: string }>("/api/auth/signup", { body: f, auth: false, quiet: true, ok: "Your restaurant is ready" });
      localStorage.setItem("rs.slug", r.tenantSlug);
      await signIn(r.token);
      nav("/app/menu");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth-wrap">
      <form className="card pad stack auth-card" onSubmit={submit}>
        <ParosaWordmark size={32} />
        <h1>Set up your restaurant</h1>
        {error && <div className="error" role="alert">{error}</div>}
        <Field label="Restaurant name">
          <input className="input" value={f.restaurantName} required onChange={(e) => setF({ ...f, restaurantName: e.target.value, slug: slugTouched ? f.slug : slugify(e.target.value) })} />
        </Field>
        <Field label="Web address" hint={`Guests will open ${location.origin}/r/${f.slug || "your-name"}`}>
          <input className="input" value={f.slug} required pattern="[a-z0-9][a-z0-9-]{1,38}[a-z0-9]" onChange={(e) => { setSlugTouched(true); setF({ ...f, slug: slugify(e.target.value) }); }} />
        </Field>
        <Field label="Your name">
          <input className="input" value={f.ownerName} required onChange={(e) => setF({ ...f, ownerName: e.target.value })} />
        </Field>
        <Field label="Email">
          <input className="input" type="email" value={f.email} required autoComplete="username" onChange={(e) => setF({ ...f, email: e.target.value })} />
        </Field>
        <Field label="Password" hint="At least 8 characters">
          <input className="input" type="password" minLength={8} value={f.password} required autoComplete="new-password" onChange={(e) => setF({ ...f, password: e.target.value })} />
        </Field>
        <button className="btn primary lg" disabled={busy}>{busy ? "Creating…" : "Create restaurant"}</button>
        <div className="small muted">Already set up? <Link to="/login">Sign in</Link></div>
      </form>
    </div>
  );
}
