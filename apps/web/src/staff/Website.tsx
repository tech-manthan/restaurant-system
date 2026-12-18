import { useState, type FormEvent } from "react";
import { WEBSITE_THEMES, WEEKDAYS, type WebsiteSettings } from "@parosa/shared";
import { api } from "../lib/api";
import { useSession } from "../session";
import { Field } from "../components/ui";

type Hours = WebsiteSettings["hours"][number];
const DAYS = [1, 2, 3, 4, 5, 6, 0];
const THEME_LABEL: Record<(typeof WEBSITE_THEMES)[number], string> = { classic: "Classic", bold: "Bold", minimal: "Minimal" };

export function WebsitePage() {
  const { me, has, refresh } = useSession();
  const [w, setW] = useState<WebsiteSettings>(me!.tenant.settings.website);
  const [gallery, setGallery] = useState(w.gallery.join("\n"));
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const set = <K extends keyof WebsiteSettings>(k: K, v: WebsiteSettings[K]) => setW({ ...w, [k]: v });
  const hours = (day: number): Hours => w.hours.find((h) => h.day === day) ?? { day, closed: false, open: "11:00", close: "23:00" };
  const setHours = (h: Hours) => set("hours", [...w.hours.filter((x) => x.day !== h.day), h].sort((a, b) => a.day - b.day));
  const url = `${location.origin}/s/${me!.tenant.slug}`;

  async function save(e: FormEvent) {
    e.preventDefault();
    setErr("");
    setMsg("");
    try {
      const next = { ...w, gallery: gallery.split(/\s+/).map((g) => g.trim()).filter(Boolean), hours: DAYS.map(hours) };
      await api("/api/tenant", { method: "PATCH", body: { settings: { website: next } } });
      await refresh();
      setW(next);
      setMsg(next.enabled ? "Saved. Your website is live." : "Saved. Your website is switched off.");
    } catch (e2) {
      setErr((e2 as Error).message);
    }
  }

  return (
    <form className="stack" onSubmit={save} style={{ maxWidth: 760 }}>
      <div className="page-head">
        <h1>Website</h1>
        {w.enabled && <a className="btn" href={url} target="_blank" rel="noreferrer">Open your website ↗</a>}
      </div>
      {msg && <div className="notice small" role="status">{msg}</div>}
      {err && <div className="error" role="alert">{err}</div>}
      <div className="card pad stack">
        <label className="check"><input type="checkbox" checked={w.enabled} onChange={(e) => set("enabled", e.target.checked)} /> Publish my website at {url}</label>
        <Field label="Look">
          <select className="input" value={w.theme} onChange={(e) => set("theme", e.target.value as WebsiteSettings["theme"])}>
            {WEBSITE_THEMES.map((t) => <option key={t} value={t}>{THEME_LABEL[t]}</option>)}
          </select>
        </Field>
        <Field label="Headline"><input className="input" value={w.headline} onChange={(e) => set("headline", e.target.value)} maxLength={120} placeholder="Wood-fired tandoor since 1998" /></Field>
        <Field label="Short introduction"><textarea className="input" value={w.intro} onChange={(e) => set("intro", e.target.value)} maxLength={600} /></Field>
        <Field label="About you" hint="Leave an empty line between paragraphs."><textarea className="input" rows={5} value={w.about} onChange={(e) => set("about", e.target.value)} maxLength={2000} /></Field>
        <Field label="Cover photo link" hint="Starts with https://"><input className="input" type="url" value={w.heroImage} onChange={(e) => set("heroImage", e.target.value.trim())} placeholder="https://" /></Field>
        <Field label="Gallery photo links" hint="One https:// link per line, up to 12."><textarea className="input" rows={3} value={gallery} onChange={(e) => setGallery(e.target.value)} /></Field>
      </div>

      <div className="card pad stack">
        <h2>What's on the page</h2>
        <div className="row wrap">
          {([["menu", "Menu"], ["order", "Order online button"], ["reservations", "Book a table button"], ["gallery", "Gallery"], ["hours", "Opening hours"], ["contact", "Contact and map"]] as const).map(([k, label]) => (
            <label key={k} className="check"><input type="checkbox" checked={w.show[k]} onChange={(e) => set("show", { ...w.show, [k]: e.target.checked })} /> {label}</label>
          ))}
        </div>
        {w.show.reservations && !has("reservations") && <div className="small muted">The Book a table button shows once Reservations is on and takes online requests.</div>}
      </div>

      <div className="card pad stack">
        <h2>Opening hours</h2>
        {DAYS.map((day) => {
          const h = hours(day);
          return (
            <div key={day} className="row wrap" style={{ alignItems: "center" }}>
              <span style={{ width: 100 }}>{WEEKDAYS[day]}</span>
              <label className="check"><input type="checkbox" checked={h.closed} onChange={(e) => setHours({ ...h, closed: e.target.checked })} /> Closed</label>
              {!h.closed && (
                <>
                  <input className="input" type="time" aria-label={`${WEEKDAYS[day]} opens`} value={h.open} onChange={(e) => setHours({ ...h, open: e.target.value })} style={{ maxWidth: 130 }} />
                  <span>to</span>
                  <input className="input" type="time" aria-label={`${WEEKDAYS[day]} closes`} value={h.close} onChange={(e) => setHours({ ...h, close: e.target.value })} style={{ maxWidth: 130 }} />
                </>
              )}
            </div>
          );
        })}
      </div>

      <div className="card pad stack">
        <h2>Contact</h2>
        <Field label="Address"><textarea className="input" value={w.address} onChange={(e) => set("address", e.target.value)} maxLength={300} /></Field>
        <div className="grid g2">
          <Field label="Phone"><input className="input" value={w.phone} onChange={(e) => set("phone", e.target.value)} maxLength={16} /></Field>
          <Field label="Email"><input className="input" type="email" value={w.email} onChange={(e) => set("email", e.target.value.trim())} /></Field>
        </div>
        <Field label="Map link" hint="From Google Maps: Share > Copy link"><input className="input" type="url" value={w.mapUrl} onChange={(e) => set("mapUrl", e.target.value.trim())} placeholder="https://" /></Field>
        <div className="grid g2">
          {(["instagram", "facebook", "google", "swiggy", "zomato"] as const).map((k) => (
            <Field key={k} label={k === "google" ? "Google reviews" : k[0]!.toUpperCase() + k.slice(1)}>
              <input className="input" type="url" value={w.links[k]} onChange={(e) => set("links", { ...w.links, [k]: e.target.value.trim() })} placeholder="https://" />
            </Field>
          ))}
        </div>
      </div>

      <div className="card pad stack">
        <h2>Search engines</h2>
        <Field label="Page title" hint="Up to 70 characters"><input className="input" value={w.seoTitle} onChange={(e) => set("seoTitle", e.target.value)} maxLength={70} /></Field>
        <Field label="Description" hint="Up to 160 characters"><textarea className="input" value={w.seoDescription} onChange={(e) => set("seoDescription", e.target.value)} maxLength={160} /></Field>
      </div>
      <div><button className="btn primary">Save website</button></div>
    </form>
  );
}
