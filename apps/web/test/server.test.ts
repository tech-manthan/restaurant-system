import { describe, expect, it } from "vitest";
import { normaliseServer, readGuestLink } from "../src/lib/server";

describe("server addresses for the apps", () => {
  it("keeps https servers and local http servers for staff", () => {
    expect(normaliseServer("pos.cafe.in/login")).toBe("https://pos.cafe.in");
    expect(normaliseServer("https://pos.cafe.in:8443/x")).toBe("https://pos.cafe.in:8443");
    expect(normaliseServer("http://pos.cafe.in")).toBeNull();
    expect(normaliseServer("http://192.168.1.10:8080", { allowLocalHttp: true })).toBe("http://192.168.1.10:8080");
    expect(normaliseServer("http://evil.com", { allowLocalHttp: true })).toBeNull();
    expect(normaliseServer("https://user:pw@pos.cafe.in")).toBeNull();
    expect(normaliseServer("javascript:alert(1)")).toBeNull();
  });

  it("reads table QR codes and restaurant links, and nothing else", () => {
    expect(readGuestLink("https://app.parosa.in/r/spice-route/t/Abc123xyz_45")).toEqual({ server: "https://app.parosa.in", path: "/r/spice-route/t/Abc123xyz_45" });
    expect(readGuestLink("https://pos.cafe.in/s/spice-route")).toEqual({ server: "https://pos.cafe.in", path: "/s/spice-route" });
    expect(readGuestLink("https://app.parosa.in/app/settings")).toBeNull();
    expect(readGuestLink("https://app.parosa.in/r/../app")).toBeNull();
    expect(readGuestLink("http://app.parosa.in/r/spice-route")).toBeNull();
    expect(readGuestLink("not a link")).toBeNull();
  });
});
