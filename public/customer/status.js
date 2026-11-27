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

function drawRoundedRect(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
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
    return 'Paid';
  }
  return '';
}

function buildOverallReceiptCanvas(orders) {
  const tableLabel = $('table-label')?.textContent?.trim() || '';
  const grandTotal = orders.reduce((sum, o) => sum + Number(o.total || 0), 0);

  let lineCount = 0;
  for (const o of orders) {
    lineCount += 2;
    const items = Array.isArray(o.items) ? o.items : [];
    for (const it of items) {
      lineCount += 1.2;
      if (Array.isArray(it.options) && it.options.length > 0) lineCount += 0.85;
      if (it.notes) lineCount += 0.85;
    }
  }

  const width = 580;
  const height = Math.max(440, Math.round(240 + lineCount * 24));
  const scale = 2;

  const canvas = document.createElement('canvas');
  canvas.width = width * scale;
  canvas.height = height * scale;
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);

  ctx.fillStyle = '#f1f5f9';
  ctx.fillRect(0, 0, width, height);

  const pad = 24;
  const cardW = width - pad * 2;
  const cardH = height - pad * 2;
  ctx.fillStyle = '#ffffff';
  drawRoundedRect(ctx, pad, pad, cardW, cardH, 16);
  ctx.fill();
  ctx.strokeStyle = '#e2e8f0';
  ctx.lineWidth = 1;
  ctx.stroke();

  ctx.fillStyle = '#0a58ca';
  drawRoundedRect(ctx, pad, pad, cardW, 92, 16);
  ctx.fill();
  ctx.fillRect(pad, pad + 60, cardW, 32);

  ctx.fillStyle = '#ffffff';
  ctx.font = '700 22px system-ui, -apple-system, "Segoe UI", sans-serif';
  ctx.fillText('OVERALL ORDER RECEIPT', pad + 24, pad + 38);

  ctx.font = '500 13px system-ui, -apple-system, "Segoe UI", sans-serif';
  ctx.fillStyle = 'rgba(255,255,255,0.92)';
  const subParts = [
    tableLabel,
    `${orders.length} ${orders.length === 1 ? 'order' : 'orders'}`,
    new Date().toLocaleString(),
  ].filter(Boolean);
  ctx.fillText(subParts.join('  •  '), pad + 24, pad + 66);

  let y = pad + 118;
  ctx.fillStyle = '#f8fafc';
  drawRoundedRect(ctx, pad + 20, y - 16, cardW - 40, 52, 10);
  ctx.fill();

  ctx.fillStyle = '#64748b';
  ctx.font = '600 11px system-ui, -apple-system, "Segoe UI", sans-serif';
  ctx.fillText('TOTAL ORDERS', pad + 34, y);
  ctx.fillText('GRAND TOTAL', pad + 210, y);

  ctx.fillStyle = '#0f172a';
  ctx.font = '700 14px system-ui, -apple-system, "Segoe UI", sans-serif';
  ctx.fillText(String(orders.length), pad + 34, y + 18);
  ctx.fillStyle = '#0a58ca';
  ctx.fillText(formatPrice(grandTotal), pad + 210, y + 18);

  y += 58;

  for (const o of orders) {
    const payText = resolveOrderPaymentText(o);
    const orderMeta = payText
      ? `Order #${o.id} • ${String(o.status || '').toUpperCase()} • ${payText}`
      : `Order #${o.id} • ${String(o.status || '').toUpperCase()}`;

    ctx.fillStyle = '#0f172a';
    ctx.font = '700 13px system-ui, -apple-system, "Segoe UI", sans-serif';
    ctx.fillText(orderMeta, pad + 24, y);

    ctx.textAlign = 'right';
    ctx.fillStyle = '#334155';
    ctx.fillText(formatPrice(o.total || 0), pad + cardW - 24, y);
    ctx.textAlign = 'left';
    y += 10;

    ctx.strokeStyle = '#e2e8f0';
    ctx.beginPath();
    ctx.moveTo(pad + 24, y);
    ctx.lineTo(pad + cardW - 24, y);
    ctx.stroke();
    y += 18;

    const items = Array.isArray(o.items) ? o.items : [];
    for (const it of items) {
      ctx.fillStyle = '#0a58ca';
      ctx.font = '700 13px system-ui, -apple-system, "Segoe UI", sans-serif';
      ctx.fillText(`${it.qty}×`, pad + 28, y);

      ctx.fillStyle = '#0f172a';
      ctx.font = '600 13px system-ui, -apple-system, "Segoe UI", sans-serif';
      ctx.fillText(it.name_snapshot || '', pad + 60, y);

      ctx.textAlign = 'right';
      ctx.fillStyle = '#334155';
      ctx.fillText(formatPrice((it.price_snapshot || 0) * (it.qty || 1)), pad + cardW - 24, y);
      ctx.textAlign = 'left';
      y += 18;

      if (Array.isArray(it.options) && it.options.length > 0) {
        ctx.fillStyle = '#64748b';
        ctx.font = '500 11.5px system-ui, -apple-system, "Segoe UI", sans-serif';
        ctx.fillText(it.options.map((opt) => opt.choice_name_snapshot).join(' · '), pad + 60, y);
        y += 16;
      }
      if (it.notes) {
        ctx.fillStyle = '#b45309';
        ctx.font = 'italic 11.5px system-ui, -apple-system, "Segoe UI", sans-serif';
        ctx.fillText(`Note: ${it.notes}`, pad + 60, y);
        y += 16;
      }
    }
    y += 10;
  }

  ctx.setLineDash([5, 5]);
  ctx.strokeStyle = '#cbd5e1';
  ctx.beginPath();
  ctx.moveTo(pad + 24, y);
  ctx.lineTo(pad + cardW - 24, y);
  ctx.stroke();
  ctx.setLineDash([]);

  y += 28;
  ctx.fillStyle = '#0f172a';
  ctx.font = '700 17px system-ui, -apple-system, "Segoe UI", sans-serif';
  ctx.fillText('GRAND TOTAL', pad + 24, y);

  ctx.textAlign = 'right';
  ctx.fillStyle = '#0a58ca';
  ctx.fillText(formatPrice(grandTotal), pad + cardW - 24, y);
  ctx.textAlign = 'left';

  y += 34;
  ctx.fillStyle = '#94a3b8';
  ctx.font = '500 11px system-ui, -apple-system, "Segoe UI", sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('Overall Receipt • Saved Image Copy', width / 2, y);
  ctx.textAlign = 'left';

  return canvas;
}

function openOverallReceiptModal(orders) {
  if (!Array.isArray(orders) || orders.length === 0) return;
  document.querySelector('.receipt-modal-backdrop')?.remove();

  const canvas = buildOverallReceiptCanvas(orders);
  const dataUrl = canvas.toDataURL('image/png');

  const closeModal = () => backdrop.remove();

  const backdrop = el('div', {
    className: 'receipt-modal-backdrop',
    onclick: (e) => {
      if (e.target === backdrop) closeModal();
    },
  }, [
    el('div', { className: 'receipt-modal-card' }, [
      el('div', { className: 'receipt-modal-head' }, [
        el('h2', { text: 'Overall Receipt' }),
        el('button', {
          type: 'button',
          className: 'receipt-close-btn',
          text: '✕',
          onclick: closeModal,
        }),
      ]),
      el('div', { className: 'receipt-preview-body' }, [
        el('img', {
          className: 'receipt-preview-img',
          src: dataUrl,
          alt: 'Overall receipt preview',
        }),
      ]),
      el('div', { className: 'receipt-modal-actions' }, [
        el('button', {
          type: 'button',
          className: 'receipt-btn secondary',
          text: 'Close',
          onclick: closeModal,
        }),
        el('button', {
          type: 'button',
          className: 'receipt-btn',
          text: 'Download PNG',
          onclick: () => {
            const link = document.createElement('a');
            link.download = `overall-receipt-${Date.now()}.png`;
            link.href = dataUrl;
            document.body.appendChild(link);
            link.click();
            link.remove();
          },
        }),
      ]),
    ]),
  ]);

  document.body.appendChild(backdrop);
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
        text: `Paid • ${methodLabels[order.payment_method] || order.payment_method.toUpperCase()}`,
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
  // Subscribe to live updates for these orders
  if (orders.length > 0) {
    connectStatusSocket(new Set(orders.map((o) => o.id)));
  }

  const root = $('root');
  root.replaceChildren();

  if (orders.length === 0) {
    root.appendChild(el('div', {
      className: 'card',
      style: 'text-align:center; color:#888; padding: 2rem 1rem;',
      text: t('status.no_orders'),
    }));
  } else {
    const grandTotal = orders.reduce((sum, o) => sum + Number(o.total || 0), 0);
    root.appendChild(el('div', { className: 'overall-slip-bar' }, [
      el('span', { className: 'overall-slip-summary', text: `${orders.length} ${orders.length === 1 ? 'order' : 'orders'} • Total: ${formatPrice(grandTotal)}` }),
      el('button', { type: 'button', className: 'receipt-btn', text: 'Download Overall Slip (PNG)', onclick: () => downloadOverallReceiptSlip(orders) }),
    ]));
    const grandTotal = orders.reduce((sum, o) => sum + Number(o.total || 0), 0);
    root.appendChild(el('div', { className: 'overall-slip-bar' }, [
      el('span', { className: 'overall-slip-summary', text: `${orders.length} ${orders.length === 1 ? 'order' : 'orders'} • Total: ${formatPrice(grandTotal)}` }),
      el('button', { type: 'button', className: 'receipt-btn', text: 'View Receipt', onclick: () => openOverallReceiptModal(orders) }),
    ]));
    const grid = el('div', { className: 'orders-grid' });
    for (const o of orders) grid.appendChild(renderOrderCard(o, token));
    root.appendChild(grid);
  }

  root.appendChild(el('button', {
    className: 'order-more',
    text: t('customer.order_more'),
    onclick: () => { window.location.href = `/t/${token}`; },
  }));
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

    const sig = data.orders.map((o) => `${o.id}:${o.status}:${o.updated_at}`).join('|');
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

  // Reconnect if we have a new set of orders to watch
    if (statusSocket) {
  const nextIds = new Set(orderIds);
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

if (statusSocket) return;

  statusSocket = io({
    path: '/socket.io/',
    withCredentials: true,
    transports: ['websocket', 'polling'],
  });

  statusSocket.on('connect', () => {
    console.log('[status socket] connected');
    for (const id of orderIds) {
      statusSocket.emit('watch:order', { orderId: id });
      watchedOrderIds.add(id);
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

  refresh();
  setInterval(refresh, 30000); // 30s safety net — socket is primary
}

boot();
