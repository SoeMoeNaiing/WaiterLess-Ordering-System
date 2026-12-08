
const inflightKitchenOrders = new Set();
window.addEventListener('unhandledrejection', (ev) => {
  console.warn('[kitchen] handled async rejection:', ev.reason);
});

import { io } from '/socket.io/socket.io.esm.min.js';
import { t, initI18n } from '/i18n/i18n.js';

const $ = (id) => document.getElementById(id);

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

function ageMinutes(created_at) {
  const iso = created_at.replace(' ', 'T') + 'Z';
  return Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
}

function ageClass(mins) {
  if (mins >= 10) return 'age-late';
  if (mins >= 5) return 'age-warn';
  return '';
}

// ---------- Filter state ----------

let activeFilter = 'all';
let latestOrders = [];
let latestNewKeys = new Set();

function updateFilterUI(orders) {
  const counts = {
    all: orders.length,
    placed: orders.filter((o) => o.status === 'placed').length,
    preparing: orders.filter((o) => o.status === 'preparing').length,
    ready: orders.filter((o) => o.status === 'ready').length,
  };
  if ($('cnt-all')) $('cnt-all').textContent = String(counts.all);
  if ($('cnt-placed')) $('cnt-placed').textContent = String(counts.placed);
  if ($('cnt-preparing')) $('cnt-preparing').textContent = String(counts.preparing);
  if ($('cnt-ready')) $('cnt-ready').textContent = String(counts.ready);

  document.querySelectorAll('.filter-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.filter === activeFilter);
  });
}

function renderBoard() {
  const board = $('board');
  if (!board) return;
  updateFilterUI(latestOrders);

  const visible = activeFilter === 'all'
    ? latestOrders
    : latestOrders.filter((o) => o.status === activeFilter);

  board.replaceChildren();
  if (visible.length === 0) {
    board.appendChild(el('div', {
      className: 'empty',
      text: activeFilter === 'all' ? 'No active orders.' : `No ${activeFilter} orders.`,
    }));
    return;
  }

  for (const o of visible) {
    board.appendChild(renderOrder(o, latestNewKeys.has(orderKey(o))));
  }
}

// ---------- Sound ----------

const SOUND_KEY = 'rs_kitchen_sound';
let soundEnabled = localStorage.getItem(SOUND_KEY) !== '0';
let seenOrderKeys = new Set();
let seenOrderKeysInitialized = false;
let audioCtx = null;

function orderKey(o) { return `${o.id}:${o.created_at}`; }

function updateSoundButton() {
  const btn = $('sound-btn');
  if (!btn) return;
  btn.textContent = soundEnabled ? t('kitchen.sound_on') : t('kitchen.sound_muted');
  btn.classList.toggle('muted', !soundEnabled);
  btn.title = soundEnabled ? t('kitchen.mute_shortcut') : t('kitchen.unmute_shortcut');
}

function toggleSound() {
  soundEnabled = !soundEnabled;
  localStorage.setItem(SOUND_KEY, soundEnabled ? '1' : '0');
  updateSoundButton();
  if (soundEnabled) playNewOrderSound();
}

function ensureAudio() {
  if (!audioCtx) {
    try { audioCtx = new (window.AudioContext || window.webkitAudioContext)(); }
    catch { return null; }
  }
  if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
  return audioCtx;
}

function beep(freq, duration, delay = 0) {
  const ctx = ensureAudio();
  if (!ctx) return;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  const start = ctx.currentTime + delay;
  osc.type = 'sine';
  osc.frequency.value = freq;
  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.exponentialRampToValueAtTime(0.35, start + 0.02);
  gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(start);
  osc.stop(start + duration + 0.05);
}

function isAudioReady() {
  return audioCtx && audioCtx.state === 'running';
}

function playNewOrderSound() {
  if (!soundEnabled) return;
  if (!isAudioReady()) return;
  beep(880, 0.18, 0);
  beep(1100, 0.18, 0.20);
}

// ---------- Socket ----------

let socket = null;

function updateLiveDot(state) {
  for (const id of ['live-dot', 'live-dot-app']) {
    const dot = $(id);
    if (!dot) continue;
    dot.classList.remove('live', 'polling');
    if (state === 'live') {
      dot.classList.add('live');
      dot.title = t('kitchen.live_connected');
    } else if (state === 'polling') {
      dot.classList.add('polling');
      dot.title = t('kitchen.polling_fallback');
    } else {
      dot.title = t('kitchen.connecting');
    }
  }
}

function connectSocket() {
  if (socket) return;

  socket = io({
    path: '/socket.io/',
    withCredentials: true,
    transports: ['websocket', 'polling'],
  });

  socket.on('connected', (data) => {
    console.log('[kitchen socket] connected, scope:', data?.scope);
    updateLiveDot('live');
    refresh();
  });

  socket.on('order:new', (payload) => {
    console.log('[kitchen socket] order:new', payload?.order?.id);
    const method = payload?.payment?.method || payload?.order?.payment_method;
    const pLabel = formatPaymentLabel(method);
    const oid = payload?.order?.id;
    if (oid) {
      showKitchenLiveNotice(
        pLabel
          ? `New Paid Order #${oid} via ${pLabel}`
          : `New Order #${oid} received`
      );
    }
    refresh();
  });

  socket.on('order:updated', (payload) => {
    console.log('[kitchen socket] order:updated', payload?.order?.id || payload?.orderId);
    refresh();
  });

  socket.on('session:cleared', (payload) => {
    console.log('[kitchen socket] session:cleared', payload?.tableId);
    refresh();
  });

  socket.on('disconnect', (reason) => {
    console.log('[kitchen socket] disconnected:', reason);
    updateLiveDot('polling');
  });

  socket.on('connect_error', (err) => {
    console.warn('[kitchen socket] connect_error:', err.message);
    updateLiveDot('polling');
  });

  socket.io.on('reconnect', () => {
    console.log('[kitchen socket] reconnected');
    updateLiveDot('live');
    refresh();
  });
}

function disconnectSocket() {
  if (socket) {
    socket.disconnect();
    socket = null;
  }
  updateLiveDot('polling');
}

// ---------- Auth ----------

function showLogin() {
  $('login-view').style.display = 'block';
  $('app-view').style.display = 'none';
  $('pin-error').textContent = '';
  $('pin-input').value = '';
  setTimeout(() => $('pin-input').focus(), 50);
}

function showApp() {
  $('login-view').style.display = 'none';
  $('app-view').style.display = 'block';
}

async function login() {
  const pin = $('pin-input').value.trim();
  $('pin-error').textContent = '';
  if (!pin) { $('pin-error').textContent = t('kitchen.pin_required'); return; }

  const res = await fetch('/api/kitchen/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pin }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    $('pin-error').textContent =
      res.status === 429 ? 'Too many attempts. Try again later.' :
      (body.error || 'Login failed.');
    return;
  }
  showApp();
  ensureAudio();
  if (soundEnabled) beep(880, 0.15, 0);
  setTimeout(() => {
    if (isAudioReady()) hideAudioBanner();
  }, 100);
  connectSocket();
  refresh();
  startPolling();
}

async function logout() {
  await fetch('/api/kitchen/auth/logout', { method: 'POST' });
  disconnectSocket();
  stopPolling();
  showLogin();
}

// ---------- Order actions ----------

async function patchOrder(id, payload) {
  const res = await fetch(`/api/kitchen/orders/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (res.status === 401) {
    stopPolling();
    disconnectSocket();
    showLogin();
    return null;
  }
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    alert(`Failed: ${body.error || res.status}`);
    return null;
  }
  return res.json();
}

const PAYMENT_LABELS = {
  mmqr: 'MMQR',
  kpay: 'KBZPay',
  wavepay: 'Wave Pay',
  ayapay: 'AYA Pay',
  counter: 'Counter Pay',
};

function formatPaymentLabel(method) {
  if (!method) return null;
  return PAYMENT_LABELS[method] || method.replace(/_demo$/i, '').toUpperCase();
}

function showKitchenLiveNotice(text) {
  let box = document.getElementById('kitchen-live-toast');
  if (!box) {
    box = document.createElement('div');
    box.id = 'kitchen-live-toast';
    box.style.cssText = [
      'position:fixed;right:16px;bottom:16px;z-index:9999;',
      'background:#1f2937;color:#fff;padding:10px 14px;border-radius:10px;',
      'box-shadow:0 8px 24px rgba(15,23,42,0.18);font-size:0.88rem;font-weight:600;',
      'max-width:340px;transition:opacity 0.25s ease;'
    ].join('');
    document.body.appendChild(box);
  }
  box.textContent = text;
  box.style.opacity = '1';
  clearTimeout(box._timer);
  box._timer = setTimeout(() => {
    box.style.opacity = '0';
  }, 4200);
}

function renderOrder(o, isNew) {
  const mins = ageMinutes(o.created_at);

  const closeBtn = el('button', {
    className: 'card-close',
    text: '\u00d7',
    title: 'Cancel order',
    onclick: async () => {
      if (!confirm(t('kitchen.reject_confirm', { id: o.id, table: o.table_number }))) return;
      await patchOrder(o.id, { status: 'cancelled' });
      refresh();
    },
  });

  const head = el('div', { className: 'card-head' }, [
    el('span', { className: 'table', text: `Table ${o.table_number}` }),
    el('span', { className: 'order-id', text: `#${o.id}` }),
    el('span', { className: 'status-pill', text: o.status }),
    isNew ? el('span', { className: 'new-badge', text: 'new' }) : null,
    el('span', { className: 'age', text: `${mins}m` }),
    closeBtn,
  ]);

  const itemsList = el('ul', { className: 'items' });

  for (const it of o.items) {
    const opts = Array.isArray(it.options) ? it.options : [];
    const optText = opts.map((x) => x.choice_name_snapshot).join(' \u00b7 ');

    const line = el('li', { className: 'item-line' }, [
      el('div', { className: 'item-main' }, [
        el('span', { className: 'qty', text: `${it.qty}\u00d7` }),
        el('span', { className: 'item-name', text: it.name_snapshot }),
      ]),
      optText ? el('div', { className: 'item-options', text: optText }) : null,
      it.notes ? el('div', { className: 'item-notes', text: `Note: ${it.notes}` }) : null,
    ]);
    itemsList.appendChild(line);
  }

  const pLabel = formatPaymentLabel(o.payment_method);
  const nodes = [head];
  if (pLabel) {
    nodes.push(el('div', {
      className: 'payment-tag',
      text: `Paid • ${pLabel}`,
    }));
  }
  nodes.push(itemsList);

  if (o.notes) {
    nodes.push(el('div', { className: 'notes', text: `Order note: ${o.notes}` }));
  }

  const actions = el('div', { className: 'actions' });

  if (o.status === 'placed') {
    actions.appendChild(el('button', {
      className: 'btn-confirm',
      text: 'Confirm',
      onclick: async () => {
        await patchOrder(o.id, { status: 'preparing' });
        refresh();
      },
    }));
  } else if (o.status === 'preparing' || o.status === 'ready') {
    actions.appendChild(el('button', {
      className: 'btn-serve',
      text: 'Mark served',
      onclick: async () => {
        await patchOrder(o.id, { status: 'served' });
        refresh();
      },
    }));
  }

  nodes.push(actions);

  const cls = ['card', ageClass(mins)];
  if (o.status === 'preparing') cls.push('preparing');
  if (o.status === 'ready') cls.push('ready');
  if (isNew) cls.push('row-pulse');

  return el('div', { className: cls.filter(Boolean).join(' ') }, nodes);
}

async function refresh() {
  try {
    const res = await fetch('/api/kitchen/orders');
    if (res.status === 401) {
      stopPolling();
      disconnectSocket();
      showLogin();
      return;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const orders = await res.json();

    const newKeys = new Set();
    if (seenOrderKeysInitialized) {
      for (const o of orders) {
        if (!seenOrderKeys.has(orderKey(o))) newKeys.add(orderKey(o));
      }
      if (newKeys.size > 0) playNewOrderSound();
    }
    seenOrderKeys = new Set(orders.map(orderKey));
    seenOrderKeysInitialized = true;

    latestOrders = orders;
    latestNewKeys = newKeys;
    renderBoard();

    const now = new Date().toLocaleTimeString();
    $('status').textContent = t('kitchen.status_summary', { count: orders.length, time: now });
  } catch (e) {
    $('status').textContent = t('kitchen.error_prefix', { msg: e.message });
  }
}

// ---------- Polling (safety net — socket is primary) ----------

let pollTimer = null;
function startPolling() {
  if (pollTimer) return;
  pollTimer = setInterval(refresh, 30000);
}
function stopPolling() {
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
}

// ---------- Boot ----------

document.querySelectorAll('.filter-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    activeFilter = btn.dataset.filter || 'all';
    renderBoard();
  });
});

$('pin-submit').onclick = login;
$('pin-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') login(); });
$('logout-btn').onclick = logout;

$('sound-btn')?.addEventListener('click', toggleSound);
function showAudioBanner() {
  const banner = document.getElementById('audio-banner');
  if (banner) banner.style.display = 'flex';
}

function hideAudioBanner() {
  const banner = document.getElementById('audio-banner');
  if (banner) banner.style.display = 'none';
}

function unlockAudioAndHideBanner() {
  ensureAudio();
  setTimeout(() => {
    if (isAudioReady()) {
      hideAudioBanner();
    }
  }, 100);
}

document.addEventListener('click', unlockAudioAndHideBanner, { once: true });
document.addEventListener('keydown', unlockAudioAndHideBanner, { once: true });
document.addEventListener('touchstart', unlockAudioAndHideBanner, { once: true });

document.addEventListener('keydown', (e) => {
  if (e.target.matches('input, textarea, select')) return;
  if (e.key === 'm' || e.key === 'M') {
    e.preventDefault();
    toggleSound();
  }
});

updateSoundButton();
updateLiveDot('polling');

async function boot() {
  updateSoundButton();

  const res = await fetch('/api/kitchen/orders');
  if (res.ok) {
    showApp();
    connectSocket();
    refresh();
    startPolling();
    if (soundEnabled && !isAudioReady()) showAudioBanner();
  } else {
    showLogin();
  }
}

await initI18n();
updateSoundButton();
boot();
