import { initI18n, t, applyTranslations } from '/i18n/i18n.js';

// Socket.IO client loaded via UMD in status.html
const io = window.io;

const $ = (id) => document.getElementById(id);

let currencySymbol = '';

function parseUrl() {
  const list = window.location.pathname.match(/^\/t\/([^/?#]+)\/orders\/?$/);
  if (list) return { token: list[1] };
  const single = window.location.pathname.match(/^\/t\/([^/?#]+)\/order\/([^/?#]+)/);
  if (single) return { token: single[1], redirectFromSingle: true };
  return null;
}

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'text') node.textContent = v;
    else if (k === 'className') node.className = v;
    else if (k === 'onclick') node.onclick = v;
    else node[k] = v;
  }
  for (const c of [].concat(children)) {
    if (c == null) continue;
    node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
  }
  return node;
}

function formatPrice(n) {
  const num = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(n);
  return currencySymbol ? `${num} ${currencySymbol}` : num;
}

async function loadCurrency() {
  try {
    const s = await fetch('/api/public/settings').then((r) => r.json());
    currencySymbol = s.currency || '';
  } catch {
    currencySymbol = '';
  }
}

function timeAgo(sqlTimestamp) {
  const iso = sqlTimestamp.replace(' ', 'T') + 'Z';
  const mins = Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
  if (mins < 1) return t('status.just_now');
  if (mins === 1) return `1 ${t('status.min_ago')}`;
  if (mins < 60) return `${mins} ${t('status.min_ago')}`;
  const hrs = Math.floor(mins / 60);
  return hrs === 1 ? `1 ${t('status.hour_ago')}` : `${hrs} ${t('status.hours_ago')}`;
}

function statusInfo(status) {
  switch (status) {
    case 'placed':
      return { label: t('status.waiting'), sub: t('status.waiting_hint'), cls: 'st-waiting' };
    case 'preparing':
    case 'ready':
      return { label: t('status.confirmed'), sub: t('status.preparing'), cls: 'st-preparing' };
    case 'served':
      return { label: t('status.served'), sub: t('status.enjoy'), cls: 'st-served' };
    case 'cancelled':
      return { label: t('status.rejected'), sub: t('status.rejected_hint'), cls: 'st-cancelled' };
    default:
      return { label: status, sub: '', cls: '' };
  }
}

function resolveOrderPaymentText(order) {
  const methodLabels = {
    mmqr: 'MMQR',
    kpay: 'KBZPay',
    wavepay: 'Wave Pay',
    ayapay: 'AYA Pay',
    counter: 'Counter Pay',
  };
  if (order.payment_method) {
    const label = methodLabels[order.payment_method] || order.payment_method.toUpperCase();
    return order.payment_ref ? `${label} (${order.payment_ref})` : label;
  }
  if (order.payment_status === 'paid' || order.paid_at) {
    return t('status.paid');
  }
  return '';
}

function formatDate(value) {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  const lang = typeof getLang === 'function' ? getLang() : undefined;
  const dateStr = d.toLocaleDateString(lang, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
  const timeStr = d.toLocaleTimeString(lang, {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  return `${dateStr} · ${timeStr}`;
}

function drawRoundRect(ctx, x, y, w, h, radius) {
  const r = Math.max(0, Math.min(radius || 0, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function buildOverallReceiptCanvas(orders) {
  const tableLabel = $('table-label')?.textContent?.trim() || '';
  const activeOrders = (Array.isArray(orders) ? orders : []).filter(
    (o) => String(o?.status || '').toLowerCase() !== 'cancelled'
  );
  const grandTotal = activeOrders.reduce((sum, o) => sum + Number(o.total || 0), 0);

  let lineCount = 0;
  for (const o of activeOrders) {
    lineCount += 2.3;
    const items = Array.isArray(o.items) ? o.items : [];
    for (const it of items) {
      lineCount += 1.25;
      if (Array.isArray(it.options) && it.options.length > 0) lineCount += 0.85;
      if (it.notes) lineCount += 0.85;
    }
  }

  const width = 560;
  const height = Math.max(460, Math.round(280 + lineCount * 24));
  const scale = 2;

  const canvas = document.createElement('canvas');
  canvas.width = width * scale;
  canvas.height = height * scale;
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);

  // Subtle neutral paper backdrop
  ctx.fillStyle = '#eef2f6';
  ctx.fillRect(0, 0, width, height);

  const pad = 24;
  const cardW = width - pad * 2;
  const cardH = height - pad * 2;

  // Soft card shadow
  ctx.save();
  ctx.shadowColor = 'rgba(15, 23, 42, 0.08)';
  ctx.shadowBlur = 24;
  ctx.shadowOffsetY = 8;
  drawRoundRect(ctx, pad, pad, cardW, cardH, 20);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.restore();

  // Crisp card border
  drawRoundRect(ctx, pad, pad, cardW, cardH, 20);
  ctx.lineWidth = 1;
  ctx.strokeStyle = '#e2e8f0';
  ctx.stroke();

  // Top brand accent strip
  ctx.save();
  drawRoundRect(ctx, pad, pad, cardW, cardH, 20);
  ctx.clip();
  const grad = ctx.createLinearGradient(pad, pad, pad + cardW, pad);
  grad.addColorStop(0, '#0a58ca');
  grad.addColorStop(1, '#2563eb');
  ctx.fillStyle = grad;
  ctx.fillRect(pad, pad, cardW, 6);
  ctx.restore();

  const innerX = pad + 26;
  const innerRight = pad + cardW - 26;
  let y = pad + 38;

  // Header tag + table pill
  ctx.fillStyle = '#0a58ca';
  ctx.font = '700 11px system-ui, -apple-system, "Segoe UI", sans-serif';
  ctx.fillText('OFFICIAL ORDER RECEIPT', innerX, y);

  if (tableLabel) {
    ctx.font = '700 11.5px system-ui, -apple-system, "Segoe UI", sans-serif';
    const pillW = ctx.measureText(tableLabel).width + 20;
    const pillH = 22;
    const pillX = innerRight - pillW;
    const pillY = y - 15;
    drawRoundRect(ctx, pillX, pillY, pillW, pillH, 999);
    ctx.fillStyle = '#eff6ff';
    ctx.fill();
    ctx.strokeStyle = '#bfdbfe';
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.fillStyle = '#0a58ca';
    ctx.textAlign = 'center';
    ctx.fillText(tableLabel, pillX + pillW / 2, y);
    ctx.textAlign = 'left';
  }

  y += 26;
  ctx.fillStyle = '#0f172a';
  ctx.font = '800 22px system-ui, -apple-system, "Segoe UI", sans-serif';
  const titleText = $('restaurant-name')?.textContent?.trim() || document.title || 'Receipt';
  ctx.fillText(titleText, innerX, y);

  y += 20;
  ctx.fillStyle = '#64748b';
  ctx.font = '500 12px system-ui, -apple-system, "Segoe UI", sans-serif';
  const metaLine = `${formatDate(new Date().toISOString())}  •  ${activeOrders.length} ${activeOrders.length === 1 ? 'Order' : 'Orders'}`;
  ctx.fillText(metaLine, innerX, y);

  // Ticket tear-off divider with side notches
  y += 22;
  ctx.strokeStyle = '#cbd5e1';
  ctx.lineWidth = 1.25;
  ctx.setLineDash([5, 5]);
  ctx.beginPath();
  ctx.moveTo(pad + 12, y);
  ctx.lineTo(pad + cardW - 12, y);
  ctx.stroke();
  ctx.setLineDash([]);

  for (const notchX of [pad, pad + cardW]) {
    ctx.beginPath();
    ctx.arc(notchX, y, 9, 0, Math.PI * 2);
    ctx.fillStyle = '#eef2f6';
    ctx.fill();
  }

  y += 28;

  if (activeOrders.length === 0) {
    ctx.fillStyle = '#64748b';
    ctx.font = '500 14px system-ui, -apple-system, "Segoe UI", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('No active orders to bill', width / 2, y + 20);
    ctx.textAlign = 'left';
    y += 60;
  }

  for (const o of activeOrders) {
    const payText = typeof resolveOrderPaymentText === 'function' ? resolveOrderPaymentText(o) : '';
    const statusText = String(o.status || '').toUpperCase();

    // Order group header
    ctx.fillStyle = '#0f172a';
    ctx.font = '700 13.5px system-ui, -apple-system, "Segoe UI", sans-serif';
    const orderHeading = `Order #${o.id}`;
    ctx.fillText(orderHeading, innerX, y);

    const headingW = ctx.measureText(orderHeading).width;
    const badgeLabel = payText ? `${statusText} • ${payText}` : statusText;
    ctx.font = '600 10.5px system-ui, -apple-system, "Segoe UI", sans-serif';
    const bW = Math.min(innerRight - innerX - headingW - 95, ctx.measureText(badgeLabel).width + 14);
    if (bW > 36) {
      drawRoundRect(ctx, innerX + headingW + 10, y - 13, bW, 18, 6);
      ctx.fillStyle = '#f1f5f9';
      ctx.fill();
      ctx.fillStyle = '#475569';
      ctx.fillText(badgeLabel, innerX + headingW + 17, y - 1);
    }

    ctx.textAlign = 'right';
    ctx.fillStyle = '#334155';
    ctx.font = '700 13.5px system-ui, -apple-system, "Segoe UI", sans-serif';
    ctx.fillText(formatPrice(o.total || 0), innerRight, y);
    ctx.textAlign = 'left';
    y += 10;

    ctx.strokeStyle = '#f1f5f9';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(innerX, y);
    ctx.lineTo(innerRight, y);
    ctx.stroke();
    y += 20;

    const items = Array.isArray(o.items) ? o.items : [];
    for (const it of items) {
      ctx.fillStyle = '#0a58ca';
      ctx.font = '700 13px system-ui, -apple-system, "Segoe UI", sans-serif';
      ctx.fillText(`${it.qty}×`, innerX + 2, y);

      ctx.fillStyle = '#1e293b';
      ctx.font = '600 13px system-ui, -apple-system, "Segoe UI", sans-serif';
      ctx.fillText(it.name_snapshot, innerX + 34, y);

      ctx.textAlign = 'right';
      ctx.fillStyle = '#0f172a';
      ctx.font = '600 13px system-ui, -apple-system, "Segoe UI", sans-serif';
      ctx.fillText(formatPrice((it.price_snapshot || 0) * (it.qty || 1)), innerRight, y);
      ctx.textAlign = 'left';
      y += 19;

      if (Array.isArray(it.options) && it.options.length > 0) {
        ctx.fillStyle = '#64748b';
        ctx.font = '500 11.5px system-ui, -apple-system, "Segoe UI", sans-serif';
        ctx.fillText(it.options.map((opt) => opt.choice_name_snapshot).join(' · '), innerX + 34, y);
        y += 17;
      }

      if (it.notes) {
        ctx.fillStyle = '#b45309';
        ctx.font = 'italic 11.5px system-ui, -apple-system, "Segoe UI", sans-serif';
        ctx.fillText(`“${it.notes}”`, innerX + 34, y);
        y += 17;
      }
    }

    y += 14;
  }

  // Grand Total highlight box
  y += 2;
  drawRoundRect(ctx, innerX - 6, y - 8, cardW - 40, 48, 12);
  ctx.fillStyle = '#f8fafc';
  ctx.fill();
  ctx.strokeStyle = '#e2e8f0';
  ctx.lineWidth = 1;
  ctx.stroke();

  y += 21;
  ctx.fillStyle = '#0f172a';
  ctx.font = '800 15px system-ui, -apple-system, "Segoe UI", sans-serif';
  ctx.fillText('GRAND TOTAL', innerX + 10, y);

  ctx.textAlign = 'right';
  ctx.fillStyle = '#0a58ca';
  ctx.font = '800 18px system-ui, -apple-system, "Segoe UI", sans-serif';
  ctx.fillText(formatPrice(grandTotal), innerRight - 10, y);
  ctx.textAlign = 'left';

  y += 38;
  ctx.fillStyle = '#94a3b8';
  ctx.font = '500 11px system-ui, -apple-system, "Segoe UI", sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(t('status.overall_receipt_sub'), width / 2, y);
  ctx.textAlign = 'left';

  return canvas;
}

(function ensureReceiptModalStyles() {
  const existing = document.getElementById('receipt-full-slip-style');
  const s = existing || document.createElement('style');
  s.id = 'receipt-full-slip-style';
  s.textContent = `
    @keyframes receiptSlideUp {
      from { opacity: 0; transform: translateY(10px); }
      to { opacity: 1; transform: translateY(0); }
    }
    .floating-orders-bar {
      position: fixed;
      z-index: 60;
      pointer-events: auto;
    }
    .floating-orders-bar button,
    .floating-orders-bar a {
      pointer-events: auto;
      cursor: pointer;
    }
    .receipt-modal-backdrop.receipt-fullscreen {
      position: fixed;
      inset: 0;
      width: 100vw;
      height: 100dvh;
      max-width: none;
      max-height: none;
      z-index: 400;
      background: #eef2f6;
      display: flex;
      flex-direction: column;
      padding: 0;
      margin: 0;
      border-radius: 0;
      pointer-events: auto;
      animation: receiptSlideUp 0.18s ease-out;
    }
    .receipt-fullscreen-card {
      width: 100%;
      height: 100%;
      max-width: none;
      max-height: none;
      border-radius: 0;
      background: #eef2f6;
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }
    .receipt-fullscreen-bar {
      display: grid;
      grid-template-columns: 1fr auto 1fr;
      align-items: center;
      gap: 8px;
      padding: calc(10px + env(safe-area-inset-top, 0px)) 16px 10px;
      background: rgba(255, 255, 255, 0.92);
      backdrop-filter: blur(12px);
      -webkit-backdrop-filter: blur(12px);
      border-bottom: 1px solid #e2e8f0;
      flex-shrink: 0;
    }
    .receipt-nav-back {
      justify-self: start;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 8px 12px;
      border-radius: 10px;
      border: 1px solid #e2e8f0;
      background: #ffffff;
      color: #0f172a;
      font-size: 13.5px;
      font-weight: 600;
      cursor: pointer;
      transition: background 0.15s, border-color 0.15s;
    }
    .receipt-nav-back:hover {
      background: #f8fafc;
      border-color: #cbd5e1;
    }
    .receipt-fullscreen-title {
      margin: 0;
      font-size: 15px;
      font-weight: 700;
      color: #0f172a;
      letter-spacing: -0.01em;
      text-align: center;
      white-space: nowrap;
    }
    .receipt-table-chip {
      justify-self: end;
      font-size: 12px;
      font-weight: 700;
      color: #0a58ca;
      background: #eff6ff;
      border: 1px solid #bfdbfe;
      padding: 5px 10px;
      border-radius: 999px;
      white-space: nowrap;
    }
    .receipt-fullscreen-body {
      flex: 1;
      overflow-y: auto;
      -webkit-overflow-scrolling: touch;
      padding: 18px 14px 28px;
      display: flex;
      flex-direction: column;
      align-items: center;
    }
    .receipt-fullscreen-img {
      width: min(100%, 480px);
      height: auto;
      max-height: none;
      object-fit: contain;
      display: block;
      border-radius: 20px;
    }
    .receipt-dock {
      flex-shrink: 0;
      background: rgba(255, 255, 255, 0.95);
      backdrop-filter: blur(12px);
      -webkit-backdrop-filter: blur(12px);
      border-top: 1px solid #e2e8f0;
      padding: 12px 16px calc(12px + env(safe-area-inset-bottom, 0px));
      display: flex;
      justify-content: center;
    }
    .receipt-dock-inner {
      width: min(100%, 480px);
      display: flex;
      gap: 10px;
    }
    .receipt-dock-secondary {
      flex: 0 0 auto;
      min-height: 46px;
      padding: 0 16px;
      border-radius: 12px;
      border: 1px solid #cbd5e1;
      background: #ffffff;
      color: #1e293b;
      font-size: 14px;
      font-weight: 600;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
    }
    .receipt-dock-secondary:hover {
      background: #f8fafc;
    }
    .receipt-dock-primary {
      flex: 1;
      min-height: 46px;
      padding: 0 18px;
      border-radius: 12px;
      border: none;
      background: #0a58ca;
      color: #ffffff;
      font-size: 14.5px;
      font-weight: 700;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      box-shadow: 0 6px 16px rgba(10, 88, 202, 0.25);
      transition: background 0.15s, transform 0.1s;
    }
    .receipt-dock-primary:hover {
      background: #084298;
    }
    .receipt-dock-primary:active {
      transform: scale(0.99);
    }
  `;
  if (!existing) document.head.appendChild(s);
})();

function makeReceiptSvgIcon(kind) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('width', '16');
  svg.setAttribute('height', '16');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2.2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  const path = document.createElementNS(ns, 'path');
  if (kind === 'back') {
    path.setAttribute('d', 'M15 18l-6-6 6-6');
  } else {
    path.setAttribute('d', 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3');
  }
  svg.appendChild(path);
  return svg;
}

function openOverallReceiptModal(orders) {
  try {
    if (!Array.isArray(orders) || orders.length === 0) return;
    document.querySelector('.receipt-modal-backdrop')?.remove();

    const canvas = buildOverallReceiptCanvas(orders);
    const dataUrl = canvas.toDataURL('image/png');
    const closeModal = () => backdrop.remove();
    const downloadPng = () => {
      const link = document.createElement('a');
      link.download = `overall-receipt-${Date.now()}.png`;
      link.href = dataUrl;
      document.body.appendChild(link);
      link.click();
      link.remove();
    };

    const tableText = $('table-label')?.textContent?.trim() || '';

    const backdrop = el('div', {
      className: 'receipt-modal-backdrop receipt-fullscreen',
    }, [
      el('div', { className: 'receipt-fullscreen-card' }, [
        el('div', { className: 'receipt-fullscreen-bar' }, [
          el('button', {
            type: 'button',
            className: 'receipt-nav-back',
            onclick: closeModal,
          }, [
            makeReceiptSvgIcon('back'),
            el('span', { text: 'Back to Orders' }),
          ]),
          el('h2', {
            className: 'receipt-fullscreen-title',
            text: t('status.overall_receipt'),
          }),
          tableText
            ? el('span', { className: 'receipt-table-chip', text: tableText })
            : el('span'),
        ]),
        el('div', { className: 'receipt-fullscreen-body' }, [
          el('img', {
            className: 'receipt-fullscreen-img',
            src: dataUrl,
            alt: 'Overall receipt preview',
          }),
        ]),
        el('div', { className: 'receipt-dock' }, [
          el('div', { className: 'receipt-dock-inner' }, [
            el('button', {
              type: 'button',
              className: 'receipt-dock-secondary',
              text: 'Back to Orders',
              onclick: closeModal,
            }),
            el('button', {
              type: 'button',
              className: 'receipt-dock-primary',
              onclick: downloadPng,
            }, [
              makeReceiptSvgIcon('download'),
              el('span', { text: t('status.download_png') }),
            ]),
          ]),
        ]),
      ]),
    ]);

    document.body.appendChild(backdrop);
  } catch (err) {
    console.error('[receipt] failed to open full-screen receipt:', err);
    alert(`Receipt error: ${err?.message || err}`);
  }
}

function renderOrderCard(order, token) {
  const info = statusInfo(order.status);

  const head = el('div', { className: `order-card-head ${info.cls}` }, [
    el('div', { className: 'order-label', text: info.label }),
    el('div', { className: 'order-sub', text: info.sub }),
  ]);

  const methodLabels = {
    mmqr: 'MMQR',
    kpay: 'KBZPay',
    wavepay: 'Wave Pay',
    ayapay: 'AYA Pay',
    counter: 'Counter Pay',
  };
  const payBadge = order.payment_method
    ? el('span', {
        className: 'pay-badge',
        text: t('status.paid_via').replace('{method}', methodLabels[order.payment_method] || order.payment_method.toUpperCase()),
      })
    : null;

  const meta = el('div', { className: 'order-meta' }, [
    el('span', { className: 'order-id', text: `${t('status.order')} #${order.id}` }),
    payBadge,
    el('span', { className: 'order-time', text: timeAgo(order.created_at) }),
  ]);

  const items = order.items || [];
  const list = el('ul', { className: 'items' });
  for (const it of items) {
    const children = [
      el('span', { className: 'qty', text: `${it.qty}×` }),
      el('span', { className: 'name', text: it.name_snapshot }),
      el('span', { className: 'price', text: formatPrice(it.price_snapshot * it.qty) }),
    ];
    if (Array.isArray(it.options) && it.options.length > 0) {
      children.push(el('div', {
        className: 'item-options',
        text: it.options.map((o) => o.choice_name_snapshot).join(' · '),
      }));
    }
    if (it.notes) {
      children.push(el('div', {
        className: 'item-note',
        text: `“${it.notes}”`,
      }));
    }
    list.appendChild(el('li', {}, children));
  }

  const total = el('div', { className: 'total-row' }, [
    el('span', { text: t('status.total') }),
    el('span', { text: formatPrice(order.total) }),
  ]);

  return el('div', { className: 'card order-card' }, [head, meta, list, total]);
}

function render(orders, token) {
  const root = $('root');
  root.replaceChildren();
  root.classList.add('orders-wrap');

  if (!Array.isArray(orders) || orders.length === 0) {
    root.appendChild(el('div', {
      className: 'card',
      style: 'text-align:center; color:#888; padding: 2rem 1rem;',
      text: t('status.no_orders'),
    }));
    return;
  }

  const grid = el('div', { className: 'orders-grid' });
  for (const o of orders) grid.appendChild(renderOrderCard(o, token));
  root.appendChild(grid);

  const orderMoreHref = `/t/${encodeURIComponent(token)}`;
  const floatingActions = [
    el('button', {
      type: 'button',
      className: 'receipt-btn',
      text: t('status.view_receipt'),
      onclick: () => openOverallReceiptModal(orders),
    }),
    el('a', {
      className: 'floating-order-more-btn',
      href: orderMoreHref,
      text: '+ Order More',
    }),
  ];
  root.appendChild(el('div', { className: 'floating-orders-bar' }, floatingActions));
}

let lastSnapshot = '';

async function refresh() {
  const parsed = parseUrl();
  if (!parsed) {
    $('root').innerHTML = '';
    $('root').appendChild(el('div', { className: 'error', text: t('customer.error_url') }));
    return;
  }

  if (parsed.redirectFromSingle) {
    window.location.replace(`/t/${parsed.token}/orders`);
    return;
  }

  try {
    const res = await fetch(`/api/customer/orders?token=${encodeURIComponent(parsed.token)}`);
    if (!res.ok) {
      let msg = t('status.error_generic');
      if (res.status === 404) msg = t('customer.error_404');
      else if (res.status === 410) msg = t('customer.error_410');
      $('root').innerHTML = '';
      $('root').appendChild(el('div', { className: 'error', text: msg }));
      return;
    }
    const data = await res.json();
    $('table-label').textContent = `${t('customer.table')} ${data.table.table_number}`;

    const orderIds = (data.orders || []).map((o) => Number(o.id)).filter((id) => Number.isInteger(id) && id > 0);
    connectStatusSocket(orderIds);

    const sig = data.orders
      .map((o) => `${o.id}:${o.status}:${o.payment_status || ''}:${o.payment_method || ''}:${o.updated_at || ''}`)
      .join('|');
    if (sig !== lastSnapshot) {
      render(data.orders, parsed.token);
      lastSnapshot = sig;
    }
  } catch (e) {
    $('root').innerHTML = '';
    $('root').appendChild(el('div', { className: 'error', text: `${t('customer.error_network')}: ${e.message}` }));
  }
}

// ---------- Socket.IO (live order status) ----------

let statusSocket = null;
let watchedOrderIds = new Set();

function connectStatusSocket(orderIds) {
  if (typeof io !== 'function') {
    console.warn('[status socket] io client not loaded');
    return;
  }

  const nextIds = new Set(orderIds);

  if (statusSocket) {
    for (const prevId of [...watchedOrderIds]) {
      if (!nextIds.has(prevId)) {
        statusSocket.emit('unwatch:order', { orderId: prevId });
        watchedOrderIds.delete(prevId);
      }
    }
    for (const id of nextIds) {
      if (!watchedOrderIds.has(id)) {
        statusSocket.emit('watch:order', { orderId: id });
        watchedOrderIds.add(id);
      }
    }
    return;
  }

  watchedOrderIds = new Set(nextIds);

  statusSocket = io({
    path: '/socket.io/',
    withCredentials: true,
    transports: ['websocket', 'polling'],
  });

  statusSocket.on('connect', () => {
    console.log('[status socket] connected');
    for (const id of watchedOrderIds) {
      statusSocket.emit('watch:order', { orderId: id });
    }
  });

  statusSocket.on('order:updated', (payload) => {
    console.log('[status socket] order:updated', payload);
    lastSnapshot = '';
    refresh();
  });

  statusSocket.on('disconnect', (reason) => {
    console.log('[status socket] disconnected:', reason);
  });

  statusSocket.on('connect_error', (err) => {
    console.warn('[status socket] connect_error:', err.message);
  });
}

async function boot() {
  await initI18n();
  applyTranslations();
  await loadCurrency();

  await refresh();
  setInterval(refresh, 30000); // 30s safety net — socket is primary
}

boot();
