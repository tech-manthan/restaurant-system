import pg from "pg";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app";
import { loadConfig, type Config } from "../src/config";
import type { AppContext } from "../src/context";
import { createPool } from "../src/db";
import { EventBus } from "../src/events";
import type { LicenceState } from "../src/licence";
import { migrate } from "../src/migrate";
import { makeProviderFactory } from "../src/payments";

const BASE = process.env.TEST_DATABASE_URL ?? "postgres://postgres@localhost:5432/postgres";

export interface TestEnv {
  app: FastifyInstance;
  ctx: AppContext;
  close: () => Promise<void>;
}

/** A fresh database + app per test file. */
export async function setup(env: Record<string, string> = {}, opts: { licence?: LicenceState; fetchFn?: typeof fetch; sendRaw?: import("../src/hardware/printer").RawSender } = {}): Promise<TestEnv> {
  const name = `rs_test_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
  const admin = new pg.Client({ connectionString: BASE });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();
  const url = BASE.replace(/\/[^/]*$/, `/${name}`);
  const cfg: Config = loadConfig({ DATABASE_URL: url, APP_SECRET: "test-secret-0123456789", PAYMENTS_MODE: "mock", ...env } as NodeJS.ProcessEnv);
  const db = createPool(url);
  await migrate(db);
  const bus = new EventBus(url);
  await bus.start();
  const ctx: AppContext = { cfg, db, bus, licence: opts.licence ?? { valid: true }, payments: makeProviderFactory(cfg, opts.fetchFn) };
  const app = await buildApp(ctx, { sendRaw: opts.sendRaw });
  await app.ready();
  return {
    app,
    ctx,
    close: async () => {
      await app.close();
      await bus.stop();
      await db.end();
      const a = new pg.Client({ connectionString: BASE });
      await a.connect();
      await a.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await a.end();
    },
  };
}

export async function signup(app: FastifyInstance, slug = "test-cafe", email = "owner@test.cafe") {
  const r = await app.inject({
    method: "POST",
    url: "/api/auth/signup",
    payload: { restaurantName: "Test Cafe", slug, ownerName: "Asha", email, password: "password123" },
  });
  if (r.statusCode !== 201) throw new Error(`signup failed ${r.statusCode} ${r.body}`);
  return r.json() as { token: string; tenantSlug: string };
}

export function auth(token: string) {
  return { authorization: `Bearer ${token}` };
}

/** A small menu + one table. */
export async function seedMenu(app: FastifyInstance, token: string) {
  const h = auth(token);
  const cat = (await app.inject({ method: "POST", url: "/api/menu/categories", headers: h, payload: { name: "Mains" } })).json();
  const paneer = (await app.inject({
    method: "POST", url: "/api/menu/items", headers: h,
    payload: { categoryId: cat.id, name: "Paneer Tikka", pricePaise: 28000, addons: [{ id: "cheese", name: "Extra cheese", pricePaise: 4000 }] },
  })).json();
  const lassi = (await app.inject({ method: "POST", url: "/api/menu/items", headers: h, payload: { categoryId: cat.id, name: "Lassi", pricePaise: 9000, taxRateBp: 1800 } })).json();
  const table = (await app.inject({ method: "POST", url: "/api/tables", headers: h, payload: { label: "T1" } })).json();
  return { cat, paneer, lassi, table };
}
