import { describe, expect, it } from "vitest";
import { httpsUrl, isOpenAt, websiteSettingsSchema } from "../src/website";

describe("website settings", () => {
  it("only takes https links", () => {
    for (const ok of ["", "https://instagram.com/spice", "https://maps.app.goo.gl/abc"]) expect(httpsUrl.safeParse(ok).success).toBe(true);
    for (const bad of ["javascript:alert(1)", "http://x.com", "https://x.com/\"onload=", "data:text/html,hi", "https://", " javascript:alert(1)//https://"]) expect(httpsUrl.safeParse(bad).success).toBe(false);
  });
  it("fills in defaults", () => {
    const s = websiteSettingsSchema.parse({});
    expect(s).toMatchObject({ enabled: false, theme: "classic", show: { menu: true, order: true } });
    expect(websiteSettingsSchema.safeParse({ gallery: ["https://a.com/1.jpg", "file:///etc/passwd"] }).success).toBe(false);
  });
});

describe("opening hours", () => {
  const hours = [
    { day: 5, closed: false, open: "18:00", close: "02:00" },
    { day: 6, closed: false, open: "12:00", close: "23:00" },
    { day: 0, closed: true, open: "12:00", close: "23:00" },
  ];
  it("knows open, closed and past midnight", () => {
    expect(isOpenAt(hours, 5, "19:00")).toBe(true);
    expect(isOpenAt(hours, 5, "17:00")).toBe(false);
    expect(isOpenAt(hours, 6, "01:30")).toBe(true);
    expect(isOpenAt(hours, 6, "11:00")).toBe(false);
    expect(isOpenAt(hours, 6, "12:30")).toBe(true);
    expect(isOpenAt(hours, 0, "13:00")).toBe(false);
  });
});

import { readSettings } from "../src/settings";
import { imageUrl } from "../src/urls";

describe("picture links and stored settings", () => {
  it("only takes plain https picture links", () => {
    expect(imageUrl.safeParse("https://cdn.x.com/a.jpg").success).toBe(true);
    for (const bad of ["javascript:alert(1)", "http://x.com/a.jpg", "https://x.com/a.jpg), url(https://evil/t", 'https://x.com/a".jpg', "data:image/png;base64,AA"]) expect(imageUrl.safeParse(bad).success).toBe(false);
  });
  it("reads old settings that break today's rules without failing", () => {
    const s = readSettings({ branding: { logoUrl: "http://old.example/logo.png", primaryColor: "#112233" }, tax: { defaultRateBp: 9999 } });
    expect(s.branding.logoUrl).toBeUndefined();
    expect(s.branding.primaryColor).toBe("#112233");
    expect(s.tax.defaultRateBp).toBe(500);
  });
});
