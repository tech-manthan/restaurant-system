import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config";

const prod = (extra: Record<string, string>) => loadConfig({ NODE_ENV: "production", PAYMENTS_MODE: "razorpay", ...extra } as NodeJS.ProcessEnv);
const strong = "k3J9v-0aQ2xW7pL4nR8sT1uY6zB5cD0eF3gH";

describe("production settings", () => {
  it("refuses a missing, example or short APP_SECRET", () => {
    expect(() => prod({})).toThrow(/APP_SECRET/);
    expect(() => prod({ APP_SECRET: "replace-with-a-long-random-secret" })).toThrow(/APP_SECRET/);
    expect(() => prod({ APP_SECRET: "short-but-random-123" })).toThrow(/APP_SECRET/);
    expect(prod({ APP_SECRET: strong }).APP_SECRET).toBe(strong);
  });

  it("refuses simulated payments unless a demo server asks for them", () => {
    expect(() => loadConfig({ NODE_ENV: "production", APP_SECRET: strong } as NodeJS.ProcessEnv)).toThrow(/PAYMENTS_MODE=mock/);
    expect(loadConfig({ NODE_ENV: "production", APP_SECRET: strong, ALLOW_MOCK_PAYMENTS: "true" } as NodeJS.ProcessEnv).PAYMENTS_MODE).toBe("mock");
  });
});
