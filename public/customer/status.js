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

function renderOrderCard(order, token) {
  const isPendingPayment = order.payment_status === 'pending_payment' && order.status !== 'cancelled';
  const info = isPendingPayment
    ? { label: 'Payment Required (Demo)', sub: 'Complete demo payment to send this order to the kitchen', cls: 'st-unpaid' }
    : statusInfo(order.status);

  const head = el('div', { className: `order-card-head ${info.cls}` }, [
    el('div', { className: 'order-label', text: info.label }),
    el('div', { className: 'order-sub', text: info.sub }),
  ]);

  const payBadge = order.payment_method
    ? el('span', {
        className: `pay-badge${isPendingPayment ? ' unpaid' : ''}`,
        text: isPendingPayment ? 'Unpaid' : `Paid (${order.payment_method.replace('_demo', '').toUpperCase()})`,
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
      el('span', { className: 'qty', text: `${it.qty}\u00d7` }),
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

  const parts = [head, meta, list, total];

  if (isPendingPayment) {
    const select = el('select', { className: 'pay-now-select' }, [
      el('option', { value: 'qr_demo', text: 'QR Pay (Demo)' }),
      el('option', { value: 'card_demo', text: 'Card (Demo)' }),
      el('option', { value: 'wallet_demo', text: 'Wallet (Demo)' }),
      el('option', { value: 'cash_demo', text: 'Counter Cash (Demo)' }),
    ]);
    const payErr = el('div', { className: 'pay-now-err', style: 'display:none;' });
    const payBtn = el('button', {
      type: 'button',
      className: 'pay-now-btn',
      text: `Pay ${formatPrice(order.total)}`,
      onclick: async () => {
        payErr.style.display = 'none';
        payBtn.disabled = true;
        payBtn.textContent = 'Paying…';
        try {
          const res = await fetch(`/api/customer/orders/${order.id}/pay`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ token, method: select.value }),
          });
          const body = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
          await loadOrders(token);
        } catch (e) {
          payErr.textContent = e.message || 'Payment failed';
          payErr.style.display = 'block';
          payBtn.disabled = false;
          payBtn.textContent = `Pay ${formatPrice(order.total)}`;
        }
      },
    });
    parts.push(el('div', { className: 'pay-now-box' }, [
      el('div', { className: 'pay-now-row' }, [select, payBtn]),
      payErr,
    ]));
  }

  if (order.status === 'served') {
    parts.push(el('div', { className: 'receipt-action' }, [
      el('a', {
        className: 'receipt-link',
        href: `/t/${token}/receipt/${order.id}`,
        target: '_blank',
        rel: 'noopener',
        text: t('receipt.view_button'),
      }),
    ]));
  }

  return el('div', { className: 'card order-card' }, parts);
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
