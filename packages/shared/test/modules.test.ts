import { describe, it, expect } from "vitest";
import { defaultModules, enabledModules, isModuleEnabled, MODULES } from "../src/modules";
import { canTransition } from "../src/orders";
import { mergeSettings, defaultSettings } from "../src/settings";

describe("modules", () => {
  it("turns on the MVP modules for a new restaurant and nothing planned", () => {
    const on = enabledModules(defaultModules());
    expect(on).toContain("qr_ordering");
    expect(on).toContain("kds");
    expect(on).not.toContain("inventory");
  });

  it("respects a tenant switching a module off", () => {
    expect(isModuleEnabled("kds", { ...defaultModules(), kds: false })).toBe(false);
  });

  it("respects a plan or licence cap", () => {
    expect(isModuleEnabled("online_payments", defaultModules(), ["qr_ordering", "pos"])).toBe(false);
    expect(isModuleEnabled("pos", defaultModules(), ["qr_ordering", "pos"])).toBe(true);
  });

  it("every module is built, and none is enabled without being switched on", () => {
    expect(Object.values(MODULES).every((m) => m.status === "available")).toBe(true);
    expect(isModuleEnabled("accounting_export", {})).toBe(false);
    expect(isModuleEnabled("accounting_export", { accounting_export: true })).toBe(true);
    // a module that needs another stays off without it
    expect(isModuleEnabled("accounting_export", { accounting_export: true, invoices: false })).toBe(false);
  });
});

describe("order status", () => {
  it("allows the kitchen flow and blocks going backwards", () => {
    expect(canTransition("placed", "preparing")).toBe(true);
    expect(canTransition("preparing", "ready")).toBe(true);
    expect(canTransition("ready", "preparing")).toBe(false);
    expect(canTransition("completed", "cancelled")).toBe(false);
  });
});

describe("settings", () => {
  it("merges a partial patch and keeps other values", () => {
    const s = mergeSettings(defaultSettings(), { tax: { gstin: "29ABCDE1234F1Z5" } });
    expect(s.tax.gstin).toBe("29ABCDE1234F1Z5");
    expect(s.tax.defaultRateBp).toBe(500);
  });

  it("rejects an invalid colour", () => {
    expect(() => mergeSettings({}, { branding: { primaryColor: "red" } })).toThrow();
  });
});

describe("default settings", () => {
  it("fills nested defaults", () => {
    const s = defaultSettings();
    expect(s.branding.primaryColor).toBe("#0F766E");
    expect(s.tax.defaultRateBp).toBe(500);
    expect(s.invoice.prefix).toBe("INV");
    expect(s.ordering.allowPayLater).toBe(true);
  });
});
