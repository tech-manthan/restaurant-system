import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { websiteSettingsSchema } from "@parosa/shared";

const refresh = vi.fn(async () => {});
vi.mock("../src/session", () => ({
  useSession: () => ({ has: () => true, refresh, me: { tenant: { slug: "spice", settings: { website: websiteSettingsSchema.parse({}) } } } }),
}));
import { SitePage } from "../src/guest/Site";
import { WebsitePage } from "../src/staff/Website";

let calls: { url: string; init?: RequestInit }[] = [];
let siteBody: unknown;
const json = (b: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } }));
beforeEach(() => {
  calls = [];
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    if (url === "/api/public/r/spice/site") return json(siteBody);
    return json({});
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("public website", () => {
  it("shows the restaurant, menu and buttons, with text never run as code", async () => {
    siteBody = {
      restaurant: { name: "Spice Route", slug: "spice", branding: { primaryColor: "#0F766E", logoUrl: "javascript:alert(1)" } },
      site: websiteSettingsSchema.parse({ enabled: true, headline: "Tandoor since 1998", about: "<img src=x onerror=alert(1)>", phone: "+91 98765", links: { instagram: "https://instagram.com/spice" }, seoTitle: "Spice Route, Indiranagar" }),
      menu: { categories: [{ id: "c1", name: "Mains" }], items: [{ id: "i1", categoryId: "c1", name: "Paneer Tikka", description: "", pricePaise: 28000, isVeg: true, isAvailable: true, imageUrl: "" }] },
      canOrder: true,
      canBook: false,
    };
    const { container } = render(<MemoryRouter initialEntries={["/s/spice"]}><Routes><Route path="/s/:slug" element={<SitePage />} /></Routes></MemoryRouter>);
    expect(await screen.findByRole("heading", { name: "Spice Route" })).toBeTruthy();
    expect(screen.getByText("Tandoor since 1998")).toBeTruthy();
    expect(screen.getByText("Paneer Tikka")).toBeTruthy();
    expect(screen.getByText("Order online").getAttribute("href")).toBe("/r/spice");
    expect(screen.queryByText("Book a table")).toBeNull();
    expect(screen.getByText("<img src=x onerror=alert(1)>")).toBeTruthy();
    expect(container.querySelector("img[onerror]")).toBeNull();
    expect(container.querySelector(".site-logo")).toBeNull();
    expect(screen.getByText("Instagram").getAttribute("rel")).toContain("noopener");
    await waitFor(() => expect(document.title).toBe("Spice Route, Indiranagar"));
  });
});

describe("website editor", () => {
  it("saves the site with a week of hours and gallery links", async () => {
    render(<WebsitePage />);
    fireEvent.click(screen.getByLabelText(/Publish my website/));
    fireEvent.change(screen.getByLabelText("Headline"), { target: { value: "Fresh every day" } });
    fireEvent.change(screen.getByLabelText(/Gallery photo links/), { target: { value: "https://a.com/1.jpg\nhttps://a.com/2.jpg" } });
    fireEvent.click(screen.getAllByLabelText("Closed")[6]!);
    fireEvent.click(screen.getByText("Save website"));
    expect(await screen.findByText("Saved. Your website is live.")).toBeTruthy();
    const body = JSON.parse(String(calls.find((c) => c.url === "/api/tenant")!.init!.body)).settings.website;
    expect(body).toMatchObject({ enabled: true, headline: "Fresh every day", gallery: ["https://a.com/1.jpg", "https://a.com/2.jpg"] });
    expect(body.hours).toHaveLength(7);
  });
});
