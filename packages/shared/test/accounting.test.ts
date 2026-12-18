import { describe, expect, it } from "vitest";
import { accountingSettingsSchema, csvCell, gstSummaryCsv, localDate, tallyXml, xmlEscape, zohoCsv, type ExportInvoice } from "../src/accounting";

const s = accountingSettingsSchema.parse({});
const inv = (over: Partial<ExportInvoice> = {}): ExportInvoice => ({
  invoiceNo: "INV/26-27/1", issuedAt: "2026-12-18T20:00:00Z", customerName: "Ravi & Sons", paymentStatus: "paid", paymentMethod: "upi",
  lines: [
    { name: "Paneer Tikka", qty: 2, unitPaise: 28000, rateBp: 500, taxablePaise: 56000, taxPaise: 2800, totalPaise: 58800 },
    { name: "Lassi", qty: 1, unitPaise: 9000, rateBp: 1800, taxablePaise: 9000, taxPaise: 1620, totalPaise: 10620 },
  ],
  totals: { subtotalPaise: 65000, cgstPaise: 2210, sgstPaise: 2210, roundOffPaise: -20, totalPaise: 69400 },
  ...over,
});

describe("Tally", () => {
  it("writes a balanced sales voucher in the restaurant's local date", () => {
    const x = tallyXml([inv()], s, { company: "Spice <Route>", timeZone: "Asia/Kolkata" });
    expect(x).toContain("<DATE>20261219</DATE>");
    expect(x).toContain("<VOUCHERNUMBER>INV/26-27/1</VOUCHERNUMBER>");
    expect(x).toContain("<SVCURRENTCOMPANY>Spice &lt;Route&gt;</SVCURRENTCOMPANY>");
    expect(x).toContain("Ravi &amp; Sons");
    const amounts = [...x.matchAll(/<ISDEEMEDPOSITIVE>(Yes|No)<\/ISDEEMEDPOSITIVE><AMOUNT>(-?[\d.]+)<\/AMOUNT>/g)].map((m) => Number(m[2]));
    expect(amounts.reduce((a, b) => a + b, 0)).toBeCloseTo(0, 2);
    expect(x).toContain("<LEDGERNAME>UPI Receipts</LEDGERNAME><ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE><AMOUNT>-694.00</AMOUNT>");
  });
  it("puts unpaid bills on the debtors ledger", () => {
    expect(tallyXml([inv({ paymentStatus: "unpaid", paymentMethod: null })], s, { timeZone: "Asia/Kolkata" })).toContain("<PARTYLEDGERNAME>Sundry Debtors</PARTYLEDGERNAME>");
  });
  it("escapes everything that goes in", () => {
    expect(xmlEscape(`a<b>&"'\u0001`)).toBe("a&lt;b&gt;&amp;&quot;&apos;");
  });
});

describe("Zoho and GST summary", () => {
  it("writes one row per line with the invoice's payment on the first", () => {
    const csv = zohoCsv([inv()], s, { timeZone: "Asia/Kolkata" }).trim().split("\r\n");
    expect(csv).toHaveLength(3);
    expect(csv[1]).toBe("2026-12-19,INV/26-27/1,Paid,Ravi & Sons,,Paneer Tikka,2,280.00,0.00,5.00,28.00,588.00,-0.20,UPI Receipts,Sales");
    expect(csv[2]).toContain(",Lassi,1,90.00,");
  });
  it("adds up tax by day and rate", () => {
    const csv = gstSummaryCsv([inv(), inv({ invoiceNo: "INV/26-27/2" })], { timeZone: "Asia/Kolkata" }).trim().split("\r\n");
    expect(csv[1]).toBe("2026-12-19,5.00,2,1120.00,28.00,28.00,56.00,1176.00");
    expect(csv[2]).toBe("2026-12-19,18.00,2,180.00,16.20,16.20,32.40,212.40");
  });
  it("stops spreadsheet formulas in names", () => {
    expect(csvCell("=HYPERLINK(\"x\")")).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvCell("+91 98")).toBe("'+91 98");
    expect(csvCell(-5)).toBe("-5");
    expect(localDate("2026-12-18T20:00:00Z", "Asia/Kolkata")).toBe("2026-12-19");
  });
});
