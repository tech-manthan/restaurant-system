/** Demo restaurant "Spice Route" with a menu, tables and an owner login. Safe to re-run. */
import { defaultModules, defaultSettings } from "@parosa/shared";
import { loadConfig } from "./config";
import { createPool, withTx } from "./db";
import { migrate } from "./migrate";
import { hashPassword, randomToken } from "./security";

const cfg = loadConfig();
const db = createPool(cfg.DATABASE_URL);
await migrate(db);

const slug = process.env.SEED_SLUG ?? "spice-route";
const email = process.env.SEED_EMAIL ?? "owner@spiceroute.test";
const password = process.env.SEED_PASSWORD ?? "spiceroute123";

const exists = await db.query("SELECT id FROM tenants WHERE slug=$1", [slug]);
if (exists.rowCount) {
  console.log(`Demo restaurant "${slug}" already exists.`);
} else {
  const settings = defaultSettings();
  settings.branding.displayName = "Spice Route";
  settings.branding.tagline = "North Indian kitchen & tandoor";
  settings.tax.legalName = "Spice Route Foods Pvt Ltd";
  settings.tax.gstin = "29ABCDE1234F1Z5";
  settings.tax.address = "12, 100 Feet Road, Indiranagar, Bengaluru 560038";
  settings.tax.stateCode = "29";
  settings.invoice.prefix = "SR";
  settings.invoice.footer = "Thank you for dining with us!";

  await withTx(db, async (c) => {
    const t = (await c.query<{ id: string }>(
      "INSERT INTO tenants (slug, name, settings, modules) VALUES ($1,'Spice Route',$2,$3) RETURNING id",
      [slug, JSON.stringify(settings), JSON.stringify(defaultModules())],
    )).rows[0]!.id;
    const hash = await hashPassword(password);
    await c.query("INSERT INTO users (tenant_id,email,name,password_hash,role) VALUES ($1,$2,'Owner',$3,'owner')", [t, email, hash]);
    await c.query("INSERT INTO users (tenant_id,email,name,password_hash,role) VALUES ($1,'kitchen@spiceroute.test','Kitchen',$2,'kitchen')", [t, hash]);
    await c.query("INSERT INTO users (tenant_id,email,name,password_hash,role) VALUES ($1,'cashier@spiceroute.test','Cashier',$2,'cashier')", [t, hash]);
    for (let i = 1; i <= 8; i++) {
      await c.query("INSERT INTO dining_tables (tenant_id,label,seats,sort,qr_token) VALUES ($1,$2,$3,$4,$5)", [t, `T${i}`, i <= 4 ? 2 : 4, i, randomToken(12)]);
    }
    const menu: [string, [string, string, number, boolean, { id: string; name: string; pricePaise: number }[]?][]][] = [
      ["Starters", [
        ["Paneer Tikka", "Cottage cheese, tandoor-charred with peppers", 28000, true],
        ["Chicken 65", "Crisp, spicy South Indian fry", 32000, false],
        ["Hara Bhara Kebab", "Spinach and pea patties", 22000, true],
      ]],
      ["Mains", [
        ["Dal Makhani", "Black lentils slow-cooked overnight", 26000, true],
        ["Butter Chicken", "Tandoori chicken in tomato-butter gravy", 38000, false, [{ id: "extra-gravy", name: "Extra gravy", pricePaise: 6000 }]],
        ["Kadhai Paneer", "Paneer, peppers, kadhai masala", 30000, true],
        ["Veg Biryani", "Dum-cooked basmati with vegetables", 28000, true, [{ id: "raita", name: "Raita", pricePaise: 5000 }]],
      ]],
      ["Breads", [
        ["Butter Naan", "", 6000, true],
        ["Garlic Naan", "", 7000, true],
        ["Tandoori Roti", "", 4000, true],
      ]],
      ["Drinks", [
        ["Sweet Lassi", "", 9000, true],
        ["Masala Chaas", "", 7000, true],
        ["Fresh Lime Soda", "", 8000, true],
      ]],
    ];
    let cs = 0;
    for (const [cat, items] of menu) {
      const cid = (await c.query<{ id: string }>("INSERT INTO menu_categories (tenant_id,name,sort) VALUES ($1,$2,$3) RETURNING id", [t, cat, cs++])).rows[0]!.id;
      let is = 0;
      for (const [name, desc, price, veg, addons] of items) {
        await c.query(
          "INSERT INTO menu_items (tenant_id,category_id,name,description,price_paise,is_veg,sort,addons) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
          [t, cid, name, desc, price, veg, is++, JSON.stringify(addons ?? [])],
        );
      }
    }
  });
  console.log(`Created demo restaurant "${slug}". Sign in with ${email} / ${password}`);
}
await db.end();
