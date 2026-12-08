import { Router } from 'express';
import { getIO } from '../sockets/registry.js';

const ACTIVE_STATUSES = ['placed', 'preparing', 'ready'];
const ALL_STATUSES = ['placed', 'preparing', 'ready', 'served', 'cancelled'];

function orderWithItems(db, orderId) {
  const order = db.prepare(
    `SELECT o.id, o.table_id, o.status, o.total, o.notes,
            o.created_at, o.updated_at,
            t.table_number, t.label AS table_label
       FROM orders o
       JOIN tables t ON t.id = o.table_id
      WHERE o.id = ?`
  ).get(orderId);
  if (!order) return null;

  const items = db.prepare(
    `SELECT id, order_id, menu_item_id, name_snapshot, price_snapshot, qty, notes
       FROM order_items
      WHERE order_id = ?
      ORDER BY id`
  ).all(orderId);

  const optionsStmt = db.prepare(
    'SELECT group_name_snapshot, choice_name_snapshot FROM order_item_options WHERE order_item_id = ?'
  );
  const enriched = items.map((it) => ({ ...it, options: optionsStmt.all(it.id) }));

  return { ...order, items: enriched };
}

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

export function kitchenRouter({ db }) {
  const router = Router();

  // GET /api/kitchen/orders?status=active|all
  router.get('/orders', (req, res) => {
    const { status } = req.query;

    // Cleared sessions are kept for reports but are no longer actionable on
    // the kitchen display, so hide them from both the active and "all" views.
    const conditions = ['o.session_ended_at IS NULL'];
    const params = [];
    if (status !== 'all') {
      conditions.push(`o.status IN (${ACTIVE_STATUSES.map(() => '?').join(',')})`);
      params.push(...ACTIVE_STATUSES);
    }
    const whereClause = `WHERE ${conditions.join(' AND ')}`;

    const orders = db.prepare(
      `SELECT o.id, o.table_id, o.status, o.total, o.notes,
          o.payment_status, o.payment_method, o.payment_ref, o.paid_at,
              o.created_at, o.updated_at,
              t.table_number, t.label AS table_label
         FROM orders o
         JOIN tables t ON t.id = o.table_id
         ${whereClause}
        ORDER BY o.created_at ASC, o.id ASC`
    ).all(...params);

      const itemsStmt = db.prepare(
    `SELECT id, order_id, menu_item_id, name_snapshot, price_snapshot, qty, notes
       FROM order_items
      WHERE order_id = ?
      ORDER BY id`
  );

  const enriched = attachBatchedOptions(
    db,
    orders.map((o) => ({ ...o, items: itemsStmt.all(o.id) }))
  );

  res.json(enriched);
  });

  // PATCH /api/kitchen/orders/:id — update status and/or notes
  router.patch('/orders/:id', (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: 'invalid id' });
    }

    const existing = db
      .prepare('SELECT id, status, payment_status, session_ended_at FROM orders WHERE id = ?')
      .get(id);
    if (!existing) return res.status(404).json({ error: 'order not found' });
    if (existing.session_ended_at) {
      return res.status(410).json({ error: 'order session has ended' });
    }

    const ALLOWED_TRANSITIONS = {
      placed: new Set(['placed', 'preparing', 'ready', 'cancelled']),
      preparing: new Set(['preparing', 'ready', 'served', 'cancelled']),
      ready: new Set(['ready', 'served', 'cancelled']),
      served: new Set(['served']),
      cancelled: new Set(['cancelled']),
    };

    const body = req.body ?? {};
    const updates = {};

    if ('status' in body) {
      if (!ALL_STATUSES.includes(body.status)) {
        return res.status(400).json({
          error: `status must be one of: ${ALL_STATUSES.join(', ')}`,
        });
      }
      const allowedNext = ALLOWED_TRANSITIONS[existing.status] || new Set();
      if (!allowedNext.has(body.status)) {
        return res.status(409).json({
          error: `cannot transition order from ${existing.status} to ${body.status}`,
        });
      }
      if (body.status === 'cancelled' && existing.payment_status === 'paid') {
        return res.status(409).json({
          error: 'paid order cannot be cancelled from kitchen',
        });
      }
      updates.status = body.status;
    }

    if ('notes' in body) {
      if (body.notes === null || body.notes === '') {
        updates.notes = null;
      } else if (typeof body.notes === 'string') {
        updates.notes = body.notes.trim().slice(0, 500) || null;
      } else {
        return res.status(400).json({ error: 'notes must be a string or null' });
      }
    }

    if (Object.keys(updates).length === 0) {
      return res.status(400).json({ error: 'no updatable fields provided' });
    }

    const fields = Object.keys(updates).map((k) => `${k} = ?`).join(', ');
    const values = Object.values(updates);

    db.prepare(
      `UPDATE orders SET ${fields}, updated_at = CURRENT_TIMESTAMP WHERE id = ?`
    ).run(...values, id);

    const updated = orderWithItems(db, id);

    const ioInstance = getIO();
    if (ioInstance) {
      ioInstance.to('kitchen').emit('order:updated', { order: updated });
      ioInstance.to(`order-${id}`).emit('order:updated', { orderId: id });
    }

    res.json(updated);
  });

  return router;
}
