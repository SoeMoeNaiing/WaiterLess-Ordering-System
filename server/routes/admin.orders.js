import { Router } from 'express';

function attachBatchedOptions(db, ordersWithItems) {
  const allItems = [];
  for (const o of ordersWithItems) {
    for (const it of o.items) allItems.push(it);
  }
  if (allItems.length === 0) return ordersWithItems;

  const ids = allItems.map((it) => it.id);
  const placeholders = ids.map(() => '?').join(', ');
  const rows = db.prepare(
    `SELECT order_item_id, group_name_snapshot, choice_name_snapshot
       FROM order_item_options
      WHERE order_item_id IN (${placeholders})
      ORDER BY id`
  ).all(...ids);

  const byItem = new Map();
  for (const r of rows) {
    if (!byItem.has(r.order_item_id)) byItem.set(r.order_item_id, []);
    byItem.get(r.order_item_id).push({
      group_name_snapshot: r.group_name_snapshot,
      choice_name_snapshot: r.choice_name_snapshot,
    });
  }

  for (const it of allItems) {
    it.options = byItem.get(it.id) || [];
  }
  return ordersWithItems;
}

export function adminOrdersRouter({ db }) {
  const router = Router();

  // GET /api/admin/orders?from=YYYY-MM-DD&to=YYYY-MM-DD&limit=N&offset=N
  router.get('/', (req, res) => {
    const { from, to } = req.query;
    const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 500);
    const offset = Math.max(Number(req.query.offset) || 0, 0);

    const where = [];
    const params = [];

    if (from) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(from)) {
        return res.status(400).json({ error: 'from must be YYYY-MM-DD' });
      }
      where.push('o.created_at >= ?');
      params.push(from + ' 00:00:00');
    }
    if (to) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(to)) {
        return res.status(400).json({ error: 'to must be YYYY-MM-DD' });
      }
      where.push('o.created_at <= ?');
      params.push(to + ' 23:59:59');
    }

    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

    const totalRow = db.prepare(
      `SELECT COUNT(*) AS c, COALESCE(SUM(o.total), 0) AS sum
         FROM orders o ${whereSql}`
    ).get(...params);

    const orders = db.prepare(
      `SELECT o.id, o.status, o.total, o.notes, o.created_at,
              o.payment_status, o.payment_method, o.payment_ref, o.paid_at,
              t.table_number
         FROM orders o
         JOIN tables t ON t.id = o.table_id
         ${whereSql}
        ORDER BY o.created_at DESC, o.id DESC
        LIMIT ? OFFSET ?`
    ).all(...params, limit, offset);

      const itemsStmt = db.prepare(
    `SELECT id, name_snapshot, price_snapshot, qty, notes
       FROM order_items
      WHERE order_id = ?
      ORDER BY id`
  );

  const enrichedOrders = attachBatchedOptions(
    db,
    orders.map((o) => ({ ...o, items: itemsStmt.all(o.id) }))
  );

  res.json({
    total_count: totalRow.c,
    total_sum: totalRow.sum,
    limit,
    offset,
    orders: enrichedOrders,
  });
  });

  return router;
}
