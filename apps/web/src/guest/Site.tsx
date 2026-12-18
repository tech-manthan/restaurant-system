import { useEffect } from "react";
import { Link, useParams } from "react-router-dom";
import { isOpenAt, WEEKDAYS, type WebsiteSettings } from "@parosa/shared";
import { api } from "../lib/api";
import { inr } from "../lib/format";
import { Loading, Veg, useAsync } from "../components/ui";

interface SiteData {
  restaurant: { name: string; slug: string; branding: { displayName?: string; tagline?: string; primaryColor: string; logoUrl?: string } };
  site: WebsiteSettings;
  menu: { categories: { id: string; name: string }[]; items: { id: string; categoryId: string | null; name: string; description: string; pricePaise: number; isVeg: boolean; isAvailable: boolean; imageUrl: string }[] };
  canOrder: boolean;
  canBook: boolean;
}

const safe = (u: string | undefined) => (u && /^https:\/\//.test(u) ? u : "");

function localNow() {
  const d = new Date();
  return { day: d.getDay(), hhmm: `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}` };
}

/** The restaurant's public one-page website at /s/<address>. */
export function SitePage() {
  const { slug = "" } = useParams();
  const res = useAsync(() => api<SiteData>(`/api/public/r/${slug}/site`, { auth: false }), [slug]);
  const d = res.data;
  useEffect(() => {
    if (!d) return;
    const name = d.restaurant.branding.displayName || d.restaurant.name;
    document.title = d.site.seoTitle || name;
    let meta = document.querySelector('meta[name="description"]');
    if (!meta) {
      meta = document.createElement("meta");
      meta.setAttribute("name", "description");
      document.head.appendChild(meta);
    }
    meta.setAttribute("content", d.site.seoDescription || d.site.intro.slice(0, 160) || `${name} menu, hours and contact`);
    document.documentElement.style.setProperty("--brand", d.restaurant.branding.primaryColor);
  }, [d]);
  if (!d) return <div className="site"><Loading error={res.error === "This restaurant doesn't have a website here" ? "This restaurant doesn't have a website here." : res.error} /></div>;

  const { site: s, restaurant: r } = d;
  const name = r.branding.displayName || r.name;
  const hero = safe(s.heroImage);
  const now = localNow();
  const open = s.hours.length ? isOpenAt(s.hours, now.day, now.hhmm) : null;
  const links = Object.entries(s.links).filter(([, v]) => safe(v));
  const LINK_LABEL: Record<string, string> = { instagram: "Instagram", facebook: "Facebook", google: "Google reviews", swiggy: "Order on Swiggy", zomato: "Order on Zomato" };

  return (
    <div className={`site theme-${s.theme}`}>
      <header className="site-hero" style={hero ? { backgroundImage: `linear-gradient(rgba(0,0,0,.45),rgba(0,0,0,.55)), url("${hero.replace(/["\\]/g, "")}")` } : undefined}>
        <div className="site-wrap">
          {safe(r.branding.logoUrl) && <img className="site-logo" src={safe(r.branding.logoUrl)} alt="" width={64} height={64} />}
          <h1>{name}</h1>
          {(s.headline || r.branding.tagline) && <p className="site-headline">{s.headline || r.branding.tagline}</p>}
          {open !== null && <span className={`site-open ${open ? "on" : ""}`}>{open ? "Open now" : "Closed now"}</span>}
          <div className="row wrap site-cta">
            {d.canOrder && <Link className="btn primary lg" to={`/r/${r.slug}`}>Order online</Link>}
            {d.canBook && <Link className="btn lg" to={`/r/${r.slug}/book`}>Book a table</Link>}
            {s.phone && <a className="btn lg" href={`tel:${s.phone.replace(/[^0-9+]/g, "")}`}>Call</a>}
          </div>
        </div>
      </header>

      <main className="site-wrap stack" style={{ gap: 40 }}>
        {(s.intro || s.about) && (
          <section aria-labelledby="about">
            <h2 id="about">About us</h2>
            {s.intro && <p className="site-lead">{s.intro}</p>}
            {s.about && s.about.split(/\n{2,}/).map((p, i) => <p key={i}>{p}</p>)}
          </section>
        )}

        {s.show.menu && d.menu.items.length > 0 && (
          <section aria-labelledby="menu">
            <h2 id="menu">Menu</h2>
            {[...d.menu.categories, { id: "", name: "More" }].map((c) => {
              const items = d.menu.items.filter((i) => (i.categoryId ?? "") === c.id);
              if (!items.length) return null;
              return (
                <div key={c.id || "more"} className="site-cat">
                  <h3>{c.name}</h3>
                  <ul className="site-menu">
                    {items.map((i) => (
                      <li key={i.id} className={i.isAvailable ? "" : "muted"}>
                        {safe(i.imageUrl) && <img src={safe(i.imageUrl)} alt="" loading="lazy" width={72} height={72} />}
                        <div className="grow">
                          <div className="row between"><span className="row" style={{ gap: 6 }}><Veg veg={i.isVeg} /><b>{i.name}</b></span><span className="num">{inr(i.pricePaise)}</span></div>
                          {i.description && <div className="small muted">{i.description}</div>}
                          {!i.isAvailable && <div className="small">Not available today</div>}
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              );
            })}
          </section>
        )}

        {s.show.gallery && s.gallery.length > 0 && (
          <section aria-labelledby="gallery">
            <h2 id="gallery">Gallery</h2>
            <div className="site-gallery">{s.gallery.map(safe).filter(Boolean).map((g) => <img key={g} src={g} alt="" loading="lazy" />)}</div>
          </section>
        )}

        <div className="grid g2">
          {s.show.hours && s.hours.length > 0 && (
            <section aria-labelledby="hours">
              <h2 id="hours">Opening hours</h2>
              <table className="data">
                <tbody>
                  {[1, 2, 3, 4, 5, 6, 0].map((day) => {
                    const h = s.hours.find((x) => x.day === day);
                    return <tr key={day} className={day === now.day ? "today" : ""}><td>{WEEKDAYS[day]}</td><td className="right">{!h || h.closed ? "Closed" : `${h.open} to ${h.close}`}</td></tr>;
                  })}
                </tbody>
              </table>
            </section>
          )}
          {s.show.contact && (s.address || s.phone || s.email || links.length > 0) && (
            <section aria-labelledby="contact" className="stack">
              <h2 id="contact">Find us</h2>
              {s.address && <p style={{ whiteSpace: "pre-line" }}>{s.address}</p>}
              {safe(s.mapUrl) && <a href={safe(s.mapUrl)} target="_blank" rel="noopener noreferrer nofollow">Open in maps</a>}
              {s.phone && <a href={`tel:${s.phone.replace(/[^0-9+]/g, "")}`}>{s.phone}</a>}
              {s.email && <a href={`mailto:${s.email}`}>{s.email}</a>}
              {links.length > 0 && <div className="row wrap">{links.map(([k, v]) => <a key={k} className="btn sm" href={safe(v)} target="_blank" rel="noopener noreferrer nofollow">{LINK_LABEL[k] ?? k}</a>)}</div>}
            </section>
          )}
        </div>
      </main>
      <footer className="site-foot site-wrap small muted">© {new Date().getFullYear()} {name} · Made with Parosa</footer>
    </div>
  );
}
