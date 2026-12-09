import { Router } from 'express';
import zlib from 'node:zlib';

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

// --- Zero-dependency OpenXML (.xlsx) workbook builder ---
function xmlEscape(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function colLetters(idx) {
  let s = '';
  let n = idx + 1;
  while (n > 0) {
    const rem = (n - 1) % 26;
    s = String.fromCharCode(65 + rem) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

function buildWorksheetXml(rows, headerRowIndices = [0]) {
  const headerSet = new Set(headerRowIndices);
  const colWidths = [];

  for (const row of rows) {
    row.forEach((cell, cIdx) => {
      const len = String(cell ?? '').length;
      colWidths[cIdx] = Math.min(42, Math.max(colWidths[cIdx] || 10, len + 4));
    });
  }

  const colsXml = colWidths.length
    ? `<cols>${colWidths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>`
    : '';

  const rowsXml = rows
    .map((row, rIdx) => {
      const rowNum = rIdx + 1;
      const isHeader = headerSet.has(rIdx);
      const cellsXml = row
        .map((val, cIdx) => {
          const ref = `${colLetters(cIdx)}${rowNum}`;
          if (typeof val === 'number' && Number.isFinite(val)) {
            const style = isHeader ? ' s="1"' : Number.isInteger(val) ? ' s="2"' : ' s="3"';
            return `<c r="${ref}"${style}><v>${val}</v></c>`;
          }
          const style = isHeader ? ' s="1"' : '';
          return `<c r="${ref}" t="inlineStr"${style}><is><t xml:space="preserve">${xmlEscape(val)}</t></is></c>`;
        })
        .join('');
      return `<row r="${rowNum}"${isHeader ? ' ht="22" customHeight="1"' : ''}>${cellsXml}</row>`;
    })
    .join('');

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  ${colsXml}
  <sheetData>${rowsXml}</sheetData>
</worksheet>`;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function buildZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const rawBuf = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8');
    const compBuf = zlib.deflateRawSync(rawBuf);
    const crc = crc32(rawBuf);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6);
    localHeader.writeUInt16LE(8, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compBuf.length, 18);
    localHeader.writeUInt32LE(rawBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, compBuf);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(8, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compBuf.length, 20);
    centralHeader.writeUInt32LE(rawBuf.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compBuf.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const endRecord = Buffer.alloc(22);
  endRecord.writeUInt32LE(0x06054b50, 0);
  endRecord.writeUInt16LE(0, 4);
  endRecord.writeUInt16LE(0, 6);
  endRecord.writeUInt16LE(entries.length, 8);
  endRecord.writeUInt16LE(entries.length, 10);
  endRecord.writeUInt32LE(centralDir.length, 12);
  endRecord.writeUInt32LE(offset, 16);
  endRecord.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, endRecord]);
}

function buildXlsxWorkbook(sheets) {
  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="2">
    <font><sz val="11"/><name val="Calibri"/></font>
    <font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>
  </fonts>
  <fills count="3">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF0A58CA"/><bgColor indexed="64"/></patternFill></fill>
  </fills>
  <borders count="2">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border>
      <left style="thin"><color rgb="FFD0D7DE"/></left>
      <right style="thin"><color rgb="FFD0D7DE"/></right>
      <top style="thin"><color rgb="FFD0D7DE"/></top>
      <bottom style="thin"><color rgb="FFD0D7DE"/></bottom>
      <diagonal/>
    </border>
  </borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="4">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>
    <xf numFmtId="3" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1"/>
    <xf numFmtId="4" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1"/>
  </cellXfs>
</styleSheet>`;

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
  ${sheets
    .map(
      (_, i) =>
        `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
    )
    .join('\n  ')}
</Types>`;

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    ${sheets
      .map(
        (s, i) =>
          `<sheet name="${xmlEscape(s.name.slice(0, 31))}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`
      )
      .join('\n    ')}
  </sheets>
</workbook>`;

  const workbookRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${sheets
    .map(
      (_, i) =>
        `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`
    )
    .join('\n  ')}
  <Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

  const files = [
    { name: '[Content_Types].xml', data: contentTypesXml },
    { name: '_rels/.rels', data: rootRelsXml },
    { name: 'xl/workbook.xml', data: workbookXml },
    { name: 'xl/_rels/workbook.xml.rels', data: workbookRelsXml },
    { name: 'xl/styles.xml', data: stylesXml },
    ...sheets.map((s, i) => ({
      name: `xl/worksheets/sheet${i + 1}.xml`,
      data: buildWorksheetXml(s.rows, s.headerRowIndices || [0]),
    })),
  ];

  return buildZip(files);
}

function buildReportData(db, query) {
  const { range, fromDate, toDate, fromTs, toTs } = resolveRange(query);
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
    LIMIT 25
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
    LIMIT 25
  `).all(fromTs, toTs);

  return {
    range,
    fromDate,
    toDate,
    fromTs,
    toTs,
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
  };
}

export function adminReportsRouter({ db }) {
  const router = Router();

  router.get('/summary', (req, res) => {
    try {
      const report = buildReportData(db, req.query);
      res.json({
        range: report.range,
        fromDate: report.fromDate,
        toDate: report.toDate,
        kpis: report.kpis,
        series: report.series,
        paymentMethods: report.paymentMethods,
        topItems: report.topItems.slice(0, 8),
        topTables: report.topTables.slice(0, 8),
      });
    } catch (err) {
      console.error('[admin.reports] summary error:', err);
      res.status(500).json({ error: 'failed to build report summary' });
    }
  });

  router.get('/export.xlsx', (req, res) => {
    try {
      const report = buildReportData(db, req.query);
      const scopeClause = `o.status != 'cancelled' AND o.payment_status = 'paid'`;

      const orders = db.prepare(`
        SELECT
          o.id AS order_id,
          o.created_at,
          t.table_number,
          o.status,
          o.payment_status,
          COALESCE(NULLIF(TRIM(o.payment_method), ''), 'counter') AS payment_method,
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
      `).all(report.fromTs, report.toTs);

      const xlsxBuf = buildXlsxWorkbook([
        {
          name: 'Summary',
          headerRowIndices: [0, 4],
          rows: [
            ['Report Period', `${report.fromDate} to ${report.toDate}`],
            ['Range Filter', report.range],
            ['Generated At', new Date().toISOString()],
            [],
            ['Metric', 'Value'],
            ['Gross Revenue', Math.round(report.kpis.grossRevenue)],
            ['Total Orders', report.kpis.totalOrders],
            ['Paid Orders', report.kpis.paidOrders],
            ['Average Order Value', Math.round(report.kpis.avgOrderValue)],
            ['Units Sold', report.kpis.itemsSold],
          ],
        },
        {
          name: 'Daily Trend',
          rows: [
            ['Date', 'Orders', 'Revenue'],
            ...report.series.map((s) => [s.bucket, Number(s.orders_count || 0), Number(s.revenue || 0)]),
          ],
        },
        {
          name: 'Payment Mix',
          rows: [
            ['Payment Method', 'Orders', 'Revenue'],
            ...report.paymentMethods.map((m) => [
              String(m.method || 'counter').toUpperCase(),
              Number(m.orders_count || 0),
              Number(m.revenue || 0),
            ]),
          ],
        },
        {
          name: 'Top Items',
          rows: [
            ['Menu Item', 'Qty Sold', 'Revenue'],
            ...report.topItems.map((it) => [it.name, Number(it.qty_sold || 0), Number(it.revenue || 0)]),
          ],
        },
        {
          name: 'Orders',
          rows: [
            [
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
            ],
            ...orders.map((o) => [
              Number(o.order_id),
              o.created_at,
              String(o.table_number),
              o.status,
              o.payment_status,
              String(o.payment_method).toUpperCase(),
              o.payment_ref,
              Number(o.line_items || 0),
              Number(o.total_qty || 0),
              Number(o.total || 0),
            ]),
          ],
        },
      ]);

      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      );
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="waiterless-report-${report.fromDate}-to-${report.toDate}.xlsx"`
      );
      res.send(xlsxBuf);
    } catch (err) {
      console.error('[admin.reports] xlsx export error:', err);
      res.status(500).json({ error: 'failed to export Excel report' });
    }
  });

  return router;
}
