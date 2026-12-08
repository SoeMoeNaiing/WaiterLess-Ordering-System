import { Router } from 'express';

function pad2(n) {
  return String(n).padStart(2, '0');
}

function localYmd(date = new Date()) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function localDayStartUtc(ymd) {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(y, m - 1, d, 0, 0, 0, 0).toISOString().slice(0, 19).replace('T', ' ');
}

function localDayEndUtc(ymd) {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(y, m - 1, d, 23, 59, 59, 999).toISOString().slice(0, 19).replace('T', ' ');
}

function resolveRange(query) {
  const range = String(query.range || '7d');
  const now = new Date();

  if (
    range === 'custom' &&
    typeof query.from === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(query.from) &&
    typeof query.to === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(query.to)
  ) {
    const [fromDate, toDate] = query.from <= query.to ? [query.from, query.to] : [query.to, query.from];
    return {
      range: 'custom',
      fromDate,
      toDate,
      fromTs: localDayStartUtc(fromDate),
      toTs: localDayEndUtc(toDate),
    };
  }

  const days = range === 'today' ? 0 : range === '30d' ? 29 : 6;
  const start = new Date(now);
  start.setDate(now.getDate() - days);

  const fromDate = localYmd(start);
  const toDate = localYmd(now);

  return {
    range: range === 'today' || range === '30d' ? range : '7d',
    fromDate,
    toDate,
    fromTs: localDayStartUtc(fromDate),
    toTs: localDayEndUtc(toDate),
  };
}

function csvCell(v) {
  const s = v == null ? '' : String(v);
  return `"${s.replaceAll('"', '""')}"`;
}

export function adminReportsRouter({ db }) {
  const router = Router();

  router.get('/summary', (req, res) => {
    try {
      const { range, fromDate, toDate, fromTs, toTs } = resolveRange(req.query);
      const scopeClause = `o.status != 'cancelled' AND o.payment_status = 'paid'`;
      const innerScopeClause = `o2.status != 'cancelled' AND o2.payment_status = 'paid'`;

      const kpis = db.prepare(`
        SELECT
          COUNT(*) AS total_orders,
          COALESCE(SUM(o.total), 0) AS gross_revenue,
          COALESCE(AVG(o.total), 0) AS avg_order_value,
          COALESCE(SUM(CASE WHEN o.payment_status = 'paid' THEN 1 ELSE 0 END), 0) AS paid_orders,
          COALESCE(SUM(CASE WHEN o.payment_status != 'paid' THEN 1 ELSE 0 END), 0) AS unpaid_orders,
          COALESCE((
            SELECT SUM(oi.qty)
            FROM order_items oi
            JOIN orders o2 ON o2.id = oi.order_id
            WHERE o2.created_at BETWEEN ? AND ?
              AND (${innerScopeClause})
          ), 0) AS items_sold
        FROM orders o
        WHERE o.created_at BETWEEN ? AND ?
          AND (${scopeClause})
      `).get(fromTs, toTs, fromTs, toTs);

      const series = db.prepare(`
        SELECT
          date(o.created_at, 'localtime') AS bucket,
          COUNT(*) AS orders_count,
          COALESCE(SUM(o.total), 0) AS revenue
        FROM orders o
        WHERE o.created_at BETWEEN ? AND ?
          AND (${scopeClause})
        GROUP BY bucket
        ORDER BY bucket ASC
      `).all(fromTs, toTs);

      const paymentMethods = db.prepare(`
        SELECT
          COALESCE(NULLIF(TRIM(o.payment_method), ''), 'counter') AS method,
          COUNT(*) AS orders_count,
          COALESCE(SUM(o.total), 0) AS revenue
        FROM orders o
        WHERE o.created_at BETWEEN ? AND ?
          AND (${scopeClause})
        GROUP BY method
        ORDER BY revenue DESC, orders_count DESC
      `).all(fromTs, toTs);

      const topItems = db.prepare(`
        SELECT
          oi.name_snapshot AS name,
          COALESCE(SUM(oi.qty), 0) AS qty_sold,
          COALESCE(SUM(oi.qty * oi.price_snapshot), 0) AS revenue
        FROM order_items oi
        JOIN orders o ON o.id = oi.order_id
        WHERE o.created_at BETWEEN ? AND ?
          AND (${scopeClause})
        GROUP BY oi.name_snapshot
        ORDER BY revenue DESC, qty_sold DESC
        LIMIT 8
      `).all(fromTs, toTs);

      const topTables = db.prepare(`
        SELECT
          t.table_number,
          COALESCE(t.label, '') AS label,
          COUNT(o.id) AS orders_count,
          COALESCE(SUM(o.total), 0) AS revenue
        FROM orders o
        JOIN tables t ON t.id = o.table_id
        WHERE o.created_at BETWEEN ? AND ?
          AND (${scopeClause})
        GROUP BY t.id
        ORDER BY revenue DESC, orders_count DESC
        LIMIT 8
      `).all(fromTs, toTs);

      res.json({
        range,
        fromDate,
        toDate,
        kpis: {
          totalOrders: Number(kpis?.total_orders || 0),
          grossRevenue: Number(kpis?.gross_revenue || 0),
          avgOrderValue: Number(kpis?.avg_order_value || 0),
          paidOrders: Number(kpis?.paid_orders || 0),
          unpaidOrders: Number(kpis?.unpaid_orders || 0),
          itemsSold: Number(kpis?.items_sold || 0),
        },
        series,
        paymentMethods,
        topItems,
        topTables,
      });
    } catch (err) {
      console.error('[admin.reports] summary error:', err);
      res.status(500).json({ error: 'failed to build report summary' });
    }
  });

  router.get('/export.csv', (req, res) => {
    try {
      const { fromDate, toDate, fromTs, toTs } = resolveRange(req.query);
      const scopeClause = includeUnpaid
        ? `o.status != 'cancelled'`
        : `o.status != 'cancelled' AND o.payment_status = 'paid'`;

      const rows = db.prepare(`
        SELECT
          o.id AS order_id,
          o.created_at,
          t.table_number,
          o.status,
          o.payment_status,
          COALESCE(o.payment_method, '') AS payment_method,
          COALESCE(o.payment_ref, '') AS payment_ref,
          o.total,
          COUNT(oi.id) AS line_items,
          COALESCE(SUM(oi.qty), 0) AS total_qty
        FROM orders o
        JOIN tables t ON t.id = o.table_id
        LEFT JOIN order_items oi ON oi.order_id = o.id
        WHERE o.created_at BETWEEN ? AND ?
          AND (${scopeClause})
        GROUP BY o.id
        ORDER BY o.created_at DESC, o.id DESC
      `).all(fromTs, toTs);

      const header = [
        'Order ID',
        'Created At',
        'Table',
        'Status',
        'Payment Status',
        'Payment Method',
        'Payment Ref',
        'Line Items',
        'Total Qty',
        'Total',
      ].map(csvCell).join(',');

      const lines = rows.map((r) => [
        r.order_id,
        r.created_at,
        r.table_number,
        r.status,
        r.payment_status,
        r.payment_method,
        r.payment_ref,
        r.line_items,
        r.total_qty,
        r.total,
      ].map(csvCell).join(','));

      const csv = '\uFEFF' + [header, ...lines].join('\r\n');
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="waiterless-report-${fromDate}-to-${toDate}.csv"`);
      res.send(csv);
    } catch (err) {
      console.error('[admin.reports] csv export error:', err);
      res.status(500).json({ error: 'failed to export CSV report' });
    }
  });

  return router;
}
