import type { FastifyInstance, FastifyRequest } from "fastify";
import {
  lineCost,
  MOVEMENT_KINDS,
  purchaseOrderInput,
  receivePoInput,
  recipeInput,
  roundQty,
  stockItemInput,
  stockMovementInput,
  supplierInput,
  type ModuleKey,
} from "@parosa/shared";
import type { PoolClient } from "pg";
import { z } from "zod";
import { requireStaff } from "../auth";
import { tenantById, type AppContext } from "../context";
import { nextCounter, withTx, type Queryable } from "../db";
import { badRequest, conflict, notFound } from "../errors";
import { lowStock, moveStock, STOCK_COLS, type StockItemRow } from "../services/inventory";
import { requireModule } from "../tenant";
import { parse, parsePatch } from "../validate";

const uuid = z.string().uuid();

function unique(e: unknown, msg: string): never {
  if ((e as { code?: string }).code === "23505") throw conflict(msg);
  throw e;
}

async function assertStockItems(db: Queryable, tenantId: string, ids: string[]) {
  const set = [...new Set(ids)];
  if (!set.length) return;
  const r = await db.query("SELECT id FROM stock_items WHERE tenant_id=$1 AND id = ANY($2::uuid[])", [tenantId, set]);
  if (r.rowCount !== set.length) throw badRequest("A stock item in the list was not found");
}

const PO_COLS = `po.id, po.number, po.status, po.expected_on, po.notes, po.total_paise, po.created_at, po.updated_at,
  po.supplier_id, s.name AS supplier_name`;

async function getPo(db: Queryable, tenantId: string, id: string, lock = false) {
  const r = await db.query(
    `SELECT ${PO_COLS} FROM purchase_orders po JOIN suppliers s ON s.id = po.supplier_id
      WHERE po.tenant_id=$1 AND po.id=$2 ${lock ? "FOR UPDATE OF po" : ""}`,
    [tenantId, id],
  );
  const po = r.rows[0];
  if (!po) throw notFound("Purchase order not found");
  const lines = await db.query(
    `SELECT l.id, l.stock_item_id, si.name AS stock_item_name, si.unit, l.qty_ordered, l.qty_received, l.unit_cost_paise
       FROM purchase_order_lines l JOIN stock_items si ON si.id = l.stock_item_id
      WHERE l.tenant_id=$1 AND l.po_id=$2 ORDER BY si.name`,
    [tenantId, id],
  );
  return { ...po, lines: lines.rows };
}

async function writePoLines(c: PoolClient, tenantId: string, poId: string, lines: { stockItemId: string; qty: number; unitCostPaise: number }[]) {
  await c.query("DELETE FROM purchase_order_lines WHERE tenant_id=$1 AND po_id=$2", [tenantId, poId]);
  let total = 0;
  for (const l of lines) {
    await c.query(
      "INSERT INTO purchase_order_lines (tenant_id, po_id, stock_item_id, qty_ordered, unit_cost_paise) VALUES ($1,$2,$3,$4,$5)",
      [tenantId, poId, l.stockItemId, roundQty(l.qty), l.unitCostPaise],
    );
    total += lineCost(l.qty, l.unitCostPaise);
  }
  await c.query("UPDATE purchase_orders SET total_paise=$3, updated_at=now() WHERE tenant_id=$1 AND id=$2", [tenantId, poId, total]);
}

export async function inventoryRoutes(app: FastifyInstance, ctx: AppContext) {
  const S = ctx.cfg.APP_SECRET;
  const viewers = requireStaff(S, ["manager", "cashier", "kitchen"]);
  const managers = requireStaff(S, ["manager"]);

  async function gate(req: FastifyRequest, key: ModuleKey) {
    const t = await tenantById(ctx, req.staff!.tenantId);
    requireModule(t, key);
    return t;
  }

  // ---------- stock items ----------
  app.get<{ Querystring: { all?: string } }>("/api/inventory/items", { preHandler: viewers }, async (req) => {
    const t = await gate(req, "inventory");
    const r = await ctx.db.query<StockItemRow>(
      `SELECT ${STOCK_COLS} FROM stock_items WHERE tenant_id=$1 ${req.query.all === "1" ? "" : "AND is_active"} ORDER BY category, name`,
      [t.id],
    );
    return { items: r.rows.map((i) => ({ ...i, is_low: i.is_active && i.quantity <= i.low_stock_level })) };
  });

  app.get("/api/inventory/summary", { preHandler: viewers }, async (req) => {
    const t = await gate(req, "inventory");
    const r = await ctx.db.query<{ items: number; value: number }>(
      "SELECT count(*)::int AS items, coalesce(sum(greatest(quantity,0) * avg_cost_paise),0)::bigint AS value FROM stock_items WHERE tenant_id=$1 AND is_active",
      [t.id],
    );
    const low = await lowStock(ctx.db, t.id);
    return { items: r.rows[0]!.items, stockValuePaise: Number(r.rows[0]!.value), low };
  });

  app.post("/api/inventory/items", { preHandler: managers }, async (req, reply) => {
    const t = await gate(req, "inventory");
    const input = parse(stockItemInput, req.body);
    const item = await withTx(ctx.db, async (c) => {
      let row: StockItemRow;
      try {
        row = (
          await c.query<StockItemRow>(
            `INSERT INTO stock_items (tenant_id, name, unit, sku, category, low_stock_level, avg_cost_paise, is_active)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING ${STOCK_COLS}`,
            [t.id, input.name, input.unit, input.sku, input.category, roundQty(input.lowStockLevel), input.avgCostPaise, input.isActive],
          )
        ).rows[0]!;
      } catch (e) {
        unique(e, "A stock item with that name already exists");
      }
      if (input.openingQty > 0) {
        row = await moveStock(c, t.id, row.id, input.openingQty, "opening", { unitCostPaise: input.avgCostPaise, userId: req.staff!.userId });
      }
      return row;
    });
    reply.code(201);
    return item;
  });

  app.patch<{ Params: { id: string } }>("/api/inventory/items/:id", { preHandler: managers }, async (req) => {
    const t = await gate(req, "inventory");
    const id = parse(uuid, req.params.id);
    const input = parsePatch(stockItemInput.omit({ openingQty: true }), req.body);
    try {
      const r = await ctx.db.query<StockItemRow>(
        `UPDATE stock_items SET name=coalesce($3,name), unit=coalesce($4,unit), sku=coalesce($5,sku), category=coalesce($6,category),
            low_stock_level=coalesce($7,low_stock_level), avg_cost_paise=coalesce($8,avg_cost_paise), is_active=coalesce($9,is_active), updated_at=now()
          WHERE tenant_id=$1 AND id=$2 RETURNING ${STOCK_COLS}`,
        [t.id, id, input.name ?? null, input.unit ?? null, input.sku ?? null, input.category ?? null,
          input.lowStockLevel == null ? null : roundQty(input.lowStockLevel), input.avgCostPaise ?? null, input.isActive ?? null],
      );
      if (!r.rows[0]) throw notFound("Stock item not found");
      return r.rows[0];
    } catch (e) {
      return unique(e, "A stock item with that name already exists");
    }
  });

  app.post<{ Params: { id: string } }>("/api/inventory/items/:id/movements", { preHandler: managers }, async (req, reply) => {
    const t = await gate(req, "inventory");
    const id = parse(uuid, req.params.id);
    const input = parse(stockMovementInput, req.body);
    const change = input.kind === "wastage" ? -input.qty : input.qty;
    const item = await withTx(ctx.db, (c) =>
      moveStock(c, t.id, id, change, input.kind, { reason: input.reason, unitCostPaise: input.unitCostPaise ?? null, userId: req.staff!.userId }),
    );
    reply.code(201);
    return item;
  });

  app.get<{ Querystring: { itemId?: string; kind?: string; limit?: string } }>("/api/inventory/movements", { preHandler: viewers }, async (req) => {
    const t = await gate(req, "inventory");
    const q = parse(
      z.object({ itemId: uuid.optional(), kind: z.enum(MOVEMENT_KINDS).optional(), limit: z.coerce.number().int().min(1).max(500).default(100) }),
      req.query,
    );
    const r = await ctx.db.query(
      `SELECT m.id, m.stock_item_id, si.name AS stock_item_name, si.unit, m.change, m.balance_after, m.kind, m.reason, m.unit_cost_paise,
              m.ref_type, m.ref_id, m.created_at, u.name AS created_by_name
         FROM stock_movements m JOIN stock_items si ON si.id = m.stock_item_id LEFT JOIN users u ON u.id = m.created_by
        WHERE m.tenant_id=$1 AND ($2::uuid IS NULL OR m.stock_item_id=$2) AND ($3::text IS NULL OR m.kind=$3)
        ORDER BY m.created_at DESC LIMIT $4`,
      [t.id, q.itemId ?? null, q.kind ?? null, q.limit],
    );
    return { movements: r.rows };
  });

  // ---------- recipes ----------
  app.get("/api/inventory/recipes", { preHandler: viewers }, async (req) => {
    const t = await gate(req, "recipe_inventory");
    const r = await ctx.db.query<{ menu_item_id: string; stock_item_id: string; qty: number; name: string; unit: string; avg_cost_paise: number }>(
      `SELECT rl.menu_item_id, rl.stock_item_id, rl.qty, si.name, si.unit, si.avg_cost_paise
         FROM recipe_lines rl JOIN stock_items si ON si.id = rl.stock_item_id WHERE rl.tenant_id=$1 ORDER BY si.name`,
      [t.id],
    );
    const recipes: Record<string, { lines: typeof r.rows; costPaise: number }> = {};
    for (const l of r.rows) {
      const rec = (recipes[l.menu_item_id] ??= { lines: [], costPaise: 0 });
      rec.lines.push(l);
      rec.costPaise += Math.round(l.qty * l.avg_cost_paise);
    }
    return { recipes };
  });

  app.put<{ Params: { menuItemId: string } }>("/api/inventory/recipes/:menuItemId", { preHandler: managers }, async (req) => {
    const t = await gate(req, "recipe_inventory");
    const menuItemId = parse(uuid, req.params.menuItemId);
    const input = parse(recipeInput, req.body);
    const ids = input.lines.map((l) => l.stockItemId);
    if (new Set(ids).size !== ids.length) throw badRequest("Each stock item can appear once in a recipe");
    await withTx(ctx.db, async (c) => {
      const m = await c.query("SELECT 1 FROM menu_items WHERE tenant_id=$1 AND id=$2 AND NOT is_deleted", [t.id, menuItemId]);
      if (!m.rowCount) throw notFound("Dish not found");
      await assertStockItems(c, t.id, ids);
      await c.query("DELETE FROM recipe_lines WHERE tenant_id=$1 AND menu_item_id=$2", [t.id, menuItemId]);
      for (const l of input.lines) {
        await c.query("INSERT INTO recipe_lines (tenant_id, menu_item_id, stock_item_id, qty) VALUES ($1,$2,$3,$4)", [t.id, menuItemId, l.stockItemId, roundQty(l.qty)]);
      }
    });
    return { ok: true };
  });

  // ---------- suppliers ----------
  app.get("/api/inventory/suppliers", { preHandler: viewers }, async (req) => {
    const t = await gate(req, "supplier_pos");
    const r = await ctx.db.query(
      "SELECT id, name, contact_name, phone, email, gstin, address, notes, is_active FROM suppliers WHERE tenant_id=$1 ORDER BY is_active DESC, name",
      [t.id],
    );
    return { suppliers: r.rows };
  });

  app.post("/api/inventory/suppliers", { preHandler: managers }, async (req, reply) => {
    const t = await gate(req, "supplier_pos");
    const s = parse(supplierInput, req.body);
    try {
      const r = await ctx.db.query(
        `INSERT INTO suppliers (tenant_id, name, contact_name, phone, email, gstin, address, notes, is_active)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id, name, contact_name, phone, email, gstin, address, notes, is_active`,
        [t.id, s.name, s.contactName, s.phone, s.email, s.gstin, s.address, s.notes, s.isActive],
      );
      reply.code(201);
      return r.rows[0];
    } catch (e) {
      return unique(e, "A supplier with that name already exists");
    }
  });

  app.patch<{ Params: { id: string } }>("/api/inventory/suppliers/:id", { preHandler: managers }, async (req) => {
    const t = await gate(req, "supplier_pos");
    const id = parse(uuid, req.params.id);
    const s = parsePatch(supplierInput, req.body);
    try {
      const r = await ctx.db.query(
        `UPDATE suppliers SET name=coalesce($3,name), contact_name=coalesce($4,contact_name), phone=coalesce($5,phone), email=coalesce($6,email),
            gstin=coalesce($7,gstin), address=coalesce($8,address), notes=coalesce($9,notes), is_active=coalesce($10,is_active)
          WHERE tenant_id=$1 AND id=$2 RETURNING id, name, contact_name, phone, email, gstin, address, notes, is_active`,
        [t.id, id, s.name ?? null, s.contactName ?? null, s.phone ?? null, s.email ?? null, s.gstin ?? null, s.address ?? null, s.notes ?? null, s.isActive ?? null],
      );
      if (!r.rows[0]) throw notFound("Supplier not found");
      return r.rows[0];
    } catch (e) {
      return unique(e, "A supplier with that name already exists");
    }
  });

  // ---------- purchase orders ----------
  app.get<{ Querystring: { status?: string } }>("/api/inventory/purchase-orders", { preHandler: viewers }, async (req) => {
    const t = await gate(req, "supplier_pos");
    const q = parse(z.object({ status: z.enum(["draft", "ordered", "partial", "received", "cancelled"]).optional() }), req.query);
    const r = await ctx.db.query(
      `SELECT ${PO_COLS} FROM purchase_orders po JOIN suppliers s ON s.id = po.supplier_id
        WHERE po.tenant_id=$1 AND ($2::text IS NULL OR po.status=$2) ORDER BY po.created_at DESC LIMIT 200`,
      [t.id, q.status ?? null],
    );
    return { purchaseOrders: r.rows };
  });

  app.get<{ Params: { id: string } }>("/api/inventory/purchase-orders/:id", { preHandler: viewers }, async (req) => {
    const t = await gate(req, "supplier_pos");
    return getPo(ctx.db, t.id, parse(uuid, req.params.id));
  });

  app.post("/api/inventory/purchase-orders", { preHandler: managers }, async (req, reply) => {
    const t = await gate(req, "supplier_pos");
    const input = parse(purchaseOrderInput, req.body);
    const po = await withTx(ctx.db, async (c) => {
      const s = await c.query("SELECT 1 FROM suppliers WHERE tenant_id=$1 AND id=$2", [t.id, input.supplierId]);
      if (!s.rowCount) throw badRequest("Supplier not found");
      await assertStockItems(c, t.id, input.lines.map((l) => l.stockItemId));
      const number = await nextCounter(c, t.id, "purchase_order");
      const r = await c.query<{ id: string }>(
        "INSERT INTO purchase_orders (tenant_id, number, supplier_id, expected_on, notes, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id",
        [t.id, number, input.supplierId, input.expectedOn ?? null, input.notes, req.staff!.userId],
      );
      await writePoLines(c, t.id, r.rows[0]!.id, input.lines);
      return getPo(c, t.id, r.rows[0]!.id);
    });
    reply.code(201);
    return po;
  });

  app.put<{ Params: { id: string } }>("/api/inventory/purchase-orders/:id", { preHandler: managers }, async (req) => {
    const t = await gate(req, "supplier_pos");
    const id = parse(uuid, req.params.id);
    const input = parse(purchaseOrderInput, req.body);
    return withTx(ctx.db, async (c) => {
      const cur = await getPo(c, t.id, id, true);
      if (cur.status !== "draft") throw conflict("Only a draft purchase order can be edited");
      const s = await c.query("SELECT 1 FROM suppliers WHERE tenant_id=$1 AND id=$2", [t.id, input.supplierId]);
      if (!s.rowCount) throw badRequest("Supplier not found");
      await assertStockItems(c, t.id, input.lines.map((l) => l.stockItemId));
      await c.query("UPDATE purchase_orders SET supplier_id=$3, expected_on=$4, notes=$5 WHERE tenant_id=$1 AND id=$2", [
        t.id, id, input.supplierId, input.expectedOn ?? null, input.notes,
      ]);
      await writePoLines(c, t.id, id, input.lines);
      return getPo(c, t.id, id);
    });
  });

  app.post<{ Params: { id: string } }>("/api/inventory/purchase-orders/:id/place", { preHandler: managers }, async (req) => {
    const t = await gate(req, "supplier_pos");
    const id = parse(uuid, req.params.id);
    return withTx(ctx.db, async (c) => {
      const cur = await getPo(c, t.id, id, true);
      if (cur.status !== "draft") throw conflict("This purchase order was already placed");
      await c.query("UPDATE purchase_orders SET status='ordered', updated_at=now() WHERE tenant_id=$1 AND id=$2", [t.id, id]);
      return getPo(c, t.id, id);
    });
  });

  app.post<{ Params: { id: string } }>("/api/inventory/purchase-orders/:id/cancel", { preHandler: managers }, async (req) => {
    const t = await gate(req, "supplier_pos");
    const id = parse(uuid, req.params.id);
    return withTx(ctx.db, async (c) => {
      const cur = await getPo(c, t.id, id, true);
      if (!["draft", "ordered"].includes(cur.status)) throw conflict("A purchase order that has stock received can't be cancelled");
      await c.query("UPDATE purchase_orders SET status='cancelled', updated_at=now() WHERE tenant_id=$1 AND id=$2", [t.id, id]);
      return getPo(c, t.id, id);
    });
  });

  /** Record goods arriving. Each received quantity goes into stock at the PO's unit cost. */
  app.post<{ Params: { id: string } }>("/api/inventory/purchase-orders/:id/receive", { preHandler: managers }, async (req) => {
    const t = await gate(req, "supplier_pos");
    const id = parse(uuid, req.params.id);
    const input = parse(receivePoInput, req.body);
    return withTx(ctx.db, async (c) => {
      const cur = await getPo(c, t.id, id, true);
      if (!["ordered", "partial"].includes(cur.status)) throw conflict("Place the purchase order before receiving stock");
      const byId = new Map<string, { id: string; stock_item_id: string; qty_ordered: number; qty_received: number; unit_cost_paise: number }>(
        cur.lines.map((l: { id: string }) => [l.id, l]),
      );
      for (const r of input.lines) {
        const line = byId.get(r.lineId);
        if (!line) throw badRequest("A line in the delivery isn't on this purchase order");
        if (r.qty <= 0) continue;
        await c.query("UPDATE purchase_order_lines SET qty_received = qty_received + $3 WHERE tenant_id=$1 AND id=$2", [t.id, line.id, roundQty(r.qty)]);
        line.qty_received = roundQty(line.qty_received + r.qty);
        await moveStock(c, t.id, line.stock_item_id, r.qty, "purchase", {
          unitCostPaise: line.unit_cost_paise,
          reason: `PO #${cur.number} from ${cur.supplier_name}`,
          refType: "purchase_order",
          refId: id,
          userId: req.staff!.userId,
        });
      }
      const all = [...byId.values()].every((l) => l.qty_received >= l.qty_ordered);
      const any = [...byId.values()].some((l) => l.qty_received > 0);
      const status = all ? "received" : any ? "partial" : cur.status;
      await c.query("UPDATE purchase_orders SET status=$3, updated_at=now() WHERE tenant_id=$1 AND id=$2", [t.id, id, status]);
      return getPo(c, t.id, id);
    });
  });

  /** Low-stock items with a suggested reorder amount and the supplier last used for each. */
  app.get("/api/inventory/reorder", { preHandler: viewers }, async (req) => {
    const t = await gate(req, "supplier_pos");
    const low = await lowStock(ctx.db, t.id);
    if (!low.length) return { suggestions: [] };
    const last = await ctx.db.query<{ stock_item_id: string; supplier_id: string; supplier_name: string; unit_cost_paise: number }>(
      `SELECT DISTINCT ON (l.stock_item_id) l.stock_item_id, po.supplier_id, s.name AS supplier_name, l.unit_cost_paise
         FROM purchase_order_lines l JOIN purchase_orders po ON po.id = l.po_id JOIN suppliers s ON s.id = po.supplier_id
        WHERE l.tenant_id=$1 AND po.status <> 'cancelled' AND l.stock_item_id = ANY($2::uuid[])
        ORDER BY l.stock_item_id, po.created_at DESC`,
      [t.id, low.map((i) => i.id)],
    );
    const by = new Map(last.rows.map((r) => [r.stock_item_id, r]));
    return {
      suggestions: low.map((i) => {
        const l = by.get(i.id);
        return {
          item: i,
          suggestedQty: roundQty(Math.max(i.low_stock_level * 2 - i.quantity, i.low_stock_level || 1)),
          supplierId: l?.supplier_id ?? null,
          supplierName: l?.supplier_name ?? null,
          lastUnitCostPaise: l?.unit_cost_paise ?? i.avg_cost_paise,
        };
      }),
    };
  });
}
