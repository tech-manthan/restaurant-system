import pg from "pg";

export type Db = pg.Pool;
export type Queryable = pg.Pool | pg.PoolClient;

// Return bigint/numeric counts as JS numbers (values here stay well below 2^53).
pg.types.setTypeParser(20, (v) => Number(v));
pg.types.setTypeParser(1700, (v) => Number(v));
// Calendar dates stay plain YYYY-MM-DD strings, so no timezone shift creeps in.
pg.types.setTypeParser(1082, (v) => v);

export function createPool(url: string): Db {
  return new pg.Pool({ connectionString: url, max: 10 });
}

export async function withTx<T>(db: Db, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await db.connect();
  try {
    await c.query("BEGIN");
    const r = await fn(c);
    await c.query("COMMIT");
    return r;
  } catch (e) {
    await c.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

/** Atomically bump and return a per-tenant counter (order numbers, invoice numbers). */
export async function nextCounter(c: Queryable, tenantId: string, name: string): Promise<number> {
  const r = await c.query<{ value: number }>(
    `INSERT INTO counters (tenant_id, name, value) VALUES ($1, $2, 1)
     ON CONFLICT (tenant_id, name) DO UPDATE SET value = counters.value + 1
     RETURNING value`,
    [tenantId, name],
  );
  return r.rows[0]!.value;
}
