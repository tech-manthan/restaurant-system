import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { auth, seedMenu, setup, signup, type TestEnv } from "./helpers";

let env: TestEnv;
let h: Record<string, string>;

async function call(method: string, url: string, payload?: unknown, headers: Record<string, string> = h) {
  return env.app.inject({ method: method as "GET", url, headers, payload: payload as object });
}
const site = () => env.app.inject({ url: "/api/public/r/site-cafe/site" });

beforeAll(async () => {
  env = await setup();
  const { token } = await signup(env.app, "site-cafe", "o@site.cafe");
  h = auth(token);
  await seedMenu(env.app, token);
  await env.ctx.db.query("UPDATE tenants SET plan='pro'");
});
afterAll(async () => { await env.close(); });

describe("website builder", () => {
  it("has no site until the module and the site are both on", async () => {
    expect((await site()).statusCode).toBe(404);
    await call("PATCH", "/api/tenant/modules", { website_builder: true });
    expect((await site()).statusCode).toBe(404);
  });

  it("refuses unsafe links", async () => {
    for (const bad of [{ heroImage: "javascript:alert(1)" }, { links: { instagram: "http://insta.com/x" } }, { mapUrl: "data:text/html,<script>" }, { gallery: ["https://ok.com/a.jpg", "ftp://x"] }]) {
      expect((await call("PATCH", "/api/tenant", { settings: { website: bad } })).statusCode).toBe(400);
    }
  });

  it("publishes the page with the menu and what guests can do", async () => {
    const r = await call("PATCH", "/api/tenant", {
      settings: {
        website: {
          enabled: true, headline: "Tandoor since 1998", about: "<script>alert(1)</script> Family run.", phone: "+91 98765 43210",
          heroImage: "https://images.example.com/hero.jpg", links: { instagram: "https://instagram.com/sitecafe" },
          hours: [{ day: 5, open: "18:00", close: "23:30" }], show: { reservations: true },
        },
        reservations: { allowOnline: true },
      },
    });
    expect(r.statusCode).toBe(200);
    const s = (await site()).json();
    expect(s.site).toMatchObject({ headline: "Tandoor since 1998", phone: "+91 98765 43210" });
    expect(s.site.about).toBe("<script>alert(1)</script> Family run.");
    expect(s.menu.items.map((i: { name: string }) => i.name).sort()).toEqual(["Lassi", "Paneer Tikka"]);
    expect(s.canOrder).toBe(true);
    expect(s.canBook).toBe(false);
    expect(JSON.stringify(s)).not.toMatch(/secrets|password|qr_token|gstin/);
  });

  it("offers booking only when reservations are on, and hides the menu when asked", async () => {
    await call("PATCH", "/api/tenant/modules", { reservations: true });
    await call("PATCH", "/api/tenant", { settings: { website: { show: { menu: false } } } });
    const s = (await site()).json();
    expect(s.canBook).toBe(true);
    expect(s.menu.items).toEqual([]);
  });
});
