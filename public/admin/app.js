import { initI18n, t, getLang, setLang, applyTranslations } from '/i18n/i18n.js';

// Socket.IO client loaded via UMD in index.html
const io = window.io;

const $ = (id) => document.getElementById(id);

const TAB_ORDER = ['dashboard', 'tables', 'sessions', 'menu', 'live', 'orders', 'reports', 'settings'];
const PAGE_TITLES = {
  dashboard: 'admin.tab_dashboard',
  tables:    'admin.tab_tables',
  sessions:  'admin.tab_sessions',
  menu:      'admin.tab_menu',
  live:      'admin.tab_live',
  orders:    'admin.tab_orders',
  reports:   'reports.nav_link',
  settings:  'admin.tab_settings',
};

let isLoggedIn = false;
let selectedLiveOrderId = null;
let liveOrdersCache = [];

// ---------- Helpers ----------

async function api(path, opts = {}) {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json' },
    ...opts,
  });
  if (res.status === 401) { showLogin(); throw new Error('unauthorized'); }
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try { msg = (await res.json()).error || msg; } catch {}
    throw new Error(msg);
  }
  return res.status === 204 ? null : res.json();
}

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'text') node.textContent = v;
    else if (k === 'className') node.className = v;
    else if (k === 'onclick') node.onclick = v;
    else if (k === 'onerror') node.onerror = v;
    else if (k.startsWith('data-')) node.setAttribute(k, v);
    else node[k] = v;
  }
  for (const c of [].concat(children)) {
    if (c == null) continue;
    node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
  }
  return node;
}

function toast(message, kind = 'info') {
  const container = $('toast-container');
  if (!container) { console.log('[toast]', message); return; }
  const box = document.createElement('div');
  box.className = `toast toast-${kind}`;
  box.textContent = message;
  container.appendChild(box);
  requestAnimationFrame(() => box.classList.add('toast-show'));
  setTimeout(() => {
    box.classList.remove('toast-show');
    setTimeout(() => box.remove(), 250);
  }, 2800);
}

function isTyping(e) {
  if (!e) return false;
  const tag = e.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.isContentEditable;
}

function ymd(date) { return date.toLocaleDateString('en-CA'); }

// ---------- Auth ----------

function showLogin() {
  isLoggedIn = false;
  disconnectAdminSocket();
  $('splash')?.classList.add('hide');
  $('login-view').style.display = 'block';
  $('app-view').style.display = 'none';
  $('pin-error').textContent = '';
  $('pin-input').value = '';
  setTimeout(() => $('pin-input').focus(), 50);
}

function showApp() {
  isLoggedIn = true;
  $('splash')?.classList.add('hide');
  $('login-view').style.display = 'none';
  $('app-view').style.display = 'grid';
}

async function login() {
  const pin = $('pin-input').value.trim();
  $('pin-error').textContent = '';
  if (!pin) { $('pin-error').textContent = t('admin.pin_required'); return; }

  const res = await fetch('/api/admin/auth/login', {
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
  connectAdminSocket();
  loadApp();
}

async function logout() {
  disconnectAdminSocket();
  await fetch('/api/admin/auth/logout', { method: 'POST' });
  showLogin();
}

// ---------- Tables ----------

async function refresh() {
  const tables = await api('/api/admin/tables');
  const root = $('tables');
  if (!root) return;

  // Preserve checkbox selections across refresh
  const previouslySelected = new Set(
    Array.from(document.querySelectorAll('.table-checkbox:checked')).map((c) => c.dataset.tableId)
  );
  for (const tbl of tables) {
    tbl._selected = previouslySelected.has(String(tbl.id));
  }

  const countEl = $('tables-count');
  if (countEl) {
    const active = tables.filter((t) => t.is_active).length;
    const inactive = tables.length - active;
    countEl.textContent = inactive > 0
      ? `${active} active · ${inactive} inactive`
      : `${active} table${active === 1 ? '' : 's'}`;
  }

  root.replaceChildren();

  if (tables.length === 0) {
    root.innerHTML = '';
    const empty = el('p', { className: 'muted', text: 'No tables yet. Add one above.' });
    empty.style.gridColumn = '1 / -1';
    empty.style.textAlign = 'center';
    empty.style.padding = 'var(--space-8) var(--space-4)';
    root.appendChild(empty);
    updatePrintSelectedButton();
    return;
  }

  for (const tbl of tables) root.appendChild(renderTable(tbl));
  updatePrintSelectedButton();
}

function renderTable(tbl) {
  const isSelected = tbl._selected || false;

  const checkbox = el('input', {
    type: 'checkbox',
    className: 'table-checkbox',
    'data-table-id': String(tbl.id),
    checked: isSelected,
  });
  checkbox.addEventListener('change', (e) => {
    tbl._selected = e.target.checked;
    const card = checkbox.closest('.table-card');
    if (card) card.classList.toggle('is-selected', e.target.checked);
    updatePrintSelectedButton();
  });

  const activeBadge = el('span', {
    className: `badge ${tbl.is_active ? 'badge-active' : 'badge-inactive'}`,
    text: tbl.is_active ? 'Active' : 'Inactive',
  });


  const titleBlock = el('div', { className: 'table-card-title' }, [
    el('div', { className: 'table-number' }, [tbl.table_number]),
    tbl.label ? el('div', { className: 'table-label', text: tbl.label }) : null,
    el('div', { className: 'table-badges' }, [activeBadge]),
  ]);

  const head = el('div', { className: 'table-card-head' }, [checkbox, titleBlock]);

  const img = el('img', {
    className: 'table-qr',
    src: `/api/admin/tables/${tbl.id}/qr.png?size=280&v=${encodeURIComponent(tbl.qr_token)}`,
    alt: `QR for ${tbl.table_number}`,
  });
  const qrWrap = el('div', { className: 'table-qr-wrap' }, [img]);

  const token = el('div', { className: 'table-token', text: tbl.qr_token, title: tbl.qr_token });

  const renameBtn = el('button', {
    className: 'btn',
    onclick: async () => {
      const newNum = prompt(`New table number for ${tbl.table_number}:`, tbl.table_number);
      if (newNum === null) return;
      const newLabel = prompt(`New label (optional):`, tbl.label || '');
      if (newLabel === null) return;
      try {
        await api(`/api/admin/tables/${tbl.id}`, {
          method: 'PUT',
          body: JSON.stringify({
            table_number: newNum.trim() || tbl.table_number,
            label: newLabel.trim() || null,
          }),
        });
        toast('Table renamed', 'success');
        await refresh();
      } catch (e) {
        if (e.message === 'unauthorized') return;
        toast(e.message, 'error');
      }
    },
  }, [
    document.createTextNode(t('admin.btn_rename')),
  ]);

  const regenBtn = el('button', {
    className: 'btn',
    onclick: async () => {
      if (!confirm(t('admin.qr_regen_confirm', { table: tbl.table_number }))) return;
      try {
        await api(`/api/admin/tables/${tbl.id}/regenerate-token`, { method: 'POST' });
        toast('QR regenerated', 'success');
        await refresh();
      } catch (e) {
        if (e.message === 'unauthorized') return;
        if (e.message.includes('not found')) {
          toast('Table no longer exists — refreshing list', 'warn');
          await refresh();
        } else {
          toast(e.message, 'error');
        }
      }
    },
  }, [
    document.createTextNode(t('admin.btn_regen')),
  ]);

  const toggleBtn = el('button', {
    className: `btn ${tbl.is_active ? 'btn-danger' : ''}`,
    onclick: async () => {
      if (tbl.is_active && !confirm(t('admin.table_deactivate_confirm', { table: tbl.table_number }))) return;
      try {
        await api(`/api/admin/tables/${tbl.id}`, {
          method: 'PUT',
          body: JSON.stringify({ is_active: tbl.is_active ? 0 : 1 }),
        });
        toast(tbl.is_active ? 'Table deactivated' : 'Table reactivated', 'success');
        await refresh();
      } catch (e) {
        if (e.message === 'unauthorized') return;
        toast(e.message, 'error');
      }
    },
  }, [
    document.createTextNode(tbl.is_active ? t('admin.btn_deactivate') : t('admin.btn_reactivate')),
  ]);


  const actions = el('div', { className: 'table-actions' }, [
    renameBtn, regenBtn, toggleBtn,
  ]);

  return el('div', {
    className: `table-card${isSelected ? ' is-selected' : ''}${!tbl.is_active ? ' is-inactive' : ''}`,
  }, [head, qrWrap, token, actions]);
}


// ---------- Table sessions & usage (separate from QR codes) ----------

function getSessionUsageState(tbl) {
  if (!tbl.is_active) {
    return { cls: 'badge-inactive', label: t('admin.session_inactive') };
  }
  if ((tbl.active_orders_count || 0) > 0 || (tbl.open_orders_count || 0) > 0) {
    return { cls: 'badge-busy', label: t('admin.session_in_use') };
  }
  if (tbl.last_activity_at) {
    return { cls: 'badge-active', label: t('admin.session_active') };
  }
  return { cls: 'badge-idle', label: t('admin.session_available') };
}

function formatLastActivity(ts) {
  if (!ts) return t('admin.session_no_activity');
  const d = new Date(String(ts).replace(' ', 'T') + (String(ts).includes('Z') ? '' : 'Z'));
  if (Number.isNaN(d.getTime())) return String(ts);
  return d.toLocaleString();
}

async function refreshSessions() {
  const root = $('sessions-list');
  if (!root) return;
  try {
    const tables = await api('/api/admin/tables');
    root.replaceChildren();

    if (!Array.isArray(tables) || tables.length === 0) {
      root.appendChild(el('p', { className: 'muted', text: t('admin.no_tables_yet') }));
      return;
    }

    for (const tbl of tables) {
      const state = getSessionUsageState(tbl);
      const hasSession = Boolean(tbl.last_activity_at) || (tbl.active_orders_count || 0) > 0 || (tbl.open_orders_count || 0) > 0;

      const clearSessionBtn = el('button', {
        type: 'button',
        className: 'btn btn-full',
        disabled: !hasSession,
        onclick: async () => {
          const confirmMsg = t('admin.session_clear_confirm', { table: tbl.table_number });
          if (!confirm(confirmMsg)) return;
          try {
            const res = await api(`/api/admin/tables/${tbl.id}/clear-session`, { method: 'POST' });
            const doneMsg = t('admin.session_cleared', { table: tbl.table_number, count: String(res.cleared ?? 0) });
            toast(doneMsg, 'success');
            await Promise.all([refreshSessions(), refresh(), refreshLive(), refreshDashboard()]);
          } catch (e) {
            if (e.message === 'unauthorized') return;
            toast(e.message, 'error');
          }
        },
      }, [document.createTextNode(t('admin.clear_session'))]);

      const card = el('div', { className: `table-card${!tbl.is_active ? ' is-inactive' : ''}` }, [
        el('div', { className: 'table-card-head' }, [
          el('div', { className: 'table-card-title' }, [
            el('div', { className: 'table-number' }, [tbl.table_number]),
            tbl.label ? el('div', { className: 'table-label', text: tbl.label }) : null,
            el('div', { className: 'table-badges' }, [
              el('span', { className: `badge ${state.cls}`, text: state.label }),
              el('span', {
                text: `${t('admin.session_active_orders')}: ${tbl.active_orders_count || 0}`,
              }),
            ]),
          ]),
        ]),
        el('div', {
          className: 'muted',
          style: 'font-size: var(--text-xs); margin: var(--space-2) 0 var(--space-3);',
          text: `${t('admin.session_last_activity')}: ${formatLastActivity(tbl.last_activity_at)}`,
        }),
        el('div', { className: 'table-actions' }, [clearSessionBtn]),
      ]);

      root.appendChild(card);
    }
  } catch (e) {
    if (e.message !== 'unauthorized') {
      root.replaceChildren(el('p', { className: 'error', text: e.message }));
    }
  }
}

function getSelectedTableIds() {
  return Array.from(document.querySelectorAll('.table-checkbox:checked'))
    .map((c) => c.dataset.tableId);
}

function updatePrintSelectedButton() {
  const btn = $('print-selected');
  const label = $('print-selected-label');
  if (!btn) return;
  const ids = getSelectedTableIds();
  if (ids.length === 0) {
    btn.style.display = 'none';
  } else {
    btn.style.display = 'inline-flex';
    if (label) label.textContent = t('admin.print_selected', { count: ids.length });
  }
}

$('add-table').onclick = async () => {
  const table_number = $('new-table-number').value.trim();
  const label = $('new-table-label').value.trim();
  $('add-error').textContent = '';

  if (!table_number) { $('add-error').textContent = t('admin.table_number_required'); return; }
  try {
    await api('/api/admin/tables', {
      method: 'POST',
      body: JSON.stringify({ table_number, label: label || undefined }),
    });
    toast(`Table "${table_number}" added`, 'success');
    $('new-table-number').value = '';
    $('new-table-label').value = '';
    await refresh();
  } catch (e) {
    if (e.message !== 'unauthorized') $('add-error').textContent = e.message;
  }
};

// ---------- Categories ----------

async function refreshCategories() {
  const cats = await api('/api/admin/categories');
  const root = $('categories');
  if (!root) return;
  root.replaceChildren();

  const countEl = $('categories-count');
  if (countEl) {
    countEl.textContent = cats.length === 0
      ? 'No categories yet'
      : `${cats.length} categor${cats.length === 1 ? 'y' : 'ies'}`;
  }

  if (cats.length === 0) {
    const empty = el('p', {
      className: 'muted',
      text: 'No categories yet. Add one above.',
      style: 'text-align: center; padding: var(--space-5) 0; margin: 0;',
    });
    root.appendChild(empty);
    return;
  }

  for (const c of cats) root.appendChild(renderCategory(c));
}

function renderCategory(c) {
  const name = el('input', {
    type: 'text',
    value: c.name,
    className: 'input cat-name',
    placeholder: 'Category name',
  });
  const order = el('input', {
    type: 'number',
    value: c.sort_order,
    className: 'input cat-order',
    placeholder: 'Order',
  });

  const saveBtn = el('button', {
    className: 'btn btn-sm',
    onclick: async () => {
      try {
        await api(`/api/admin/categories/${c.id}`, {
          method: 'PUT',
          body: JSON.stringify({
            name: name.value.trim(),
            sort_order: Number(order.value) || 0,
          }),
        });
        toast('Category saved', 'success');
        await Promise.all([refreshCategories(), refreshMenuItems()]);
      } catch (e) {
        if (e.message === 'unauthorized') return;
        toast(e.message, 'error');
      }
    },
  }, [makeIcon('check'), document.createTextNode(t('admin.btn_save'))]);

  const delBtn = el('button', {
    className: 'btn btn-sm btn-danger',
    onclick: async () => {
      if (!confirm(t('admin.category_delete_confirm', { name: c.name }))) return;
      try {
        await api(`/api/admin/categories/${c.id}`, { method: 'DELETE' });
        toast('Category deleted', 'success');
        await Promise.all([refreshCategories(), refreshMenuItems()]);
      } catch (e) {
        if (e.message === 'unauthorized') return;
        toast(e.message, 'error');
      }
    },
  }, [makeIcon('trash'), document.createTextNode(t('admin.btn_delete'))]);

  return el('div', { className: 'category-row' }, [
    name,
    order,
    el('div', { className: 'actions-row' }, [saveBtn, delBtn]),
  ]);
}

$('add-category').onclick = async () => {
  const name = $('new-category-name').value.trim();
  const sort_order = Number($('new-category-order').value) || 0;
  $('add-category-error').textContent = '';

  if (!name) { $('add-category-error').textContent = t('admin.name_required'); return; }
  try {
    await api('/api/admin/categories', {
      method: 'POST',
      body: JSON.stringify({ name, sort_order }),
    });
    toast(`Category "${name}" added`, 'success');
    $('new-category-name').value = '';
    $('new-category-order').value = '0';
    await Promise.all([refreshCategories(), refreshMenuItems()]);
  } catch (e) {
    if (e.message !== 'unauthorized') $('add-category-error').textContent = e.message;
  }
};

// ---------- Menu items ----------

async function refreshMenuItems() {
  const [items, cats] = await Promise.all([
    api('/api/admin/menu-items'),
    api('/api/admin/categories'),
  ]);

  const newSelect = $('new-item-category');
  if (newSelect) {
    newSelect.replaceChildren(el('option', { value: '', text: 'Uncategorized' }));
    for (const c of cats) newSelect.appendChild(el('option', { value: String(c.id), text: c.name }));
  }

  const root = $('menu-items');
  if (!root) return;
  root.replaceChildren();

  const countEl = $('menu-items-count');
  if (countEl) {
    countEl.textContent = items.length === 0
      ? 'No items yet'
      : `${items.length} item${items.length === 1 ? '' : 's'}`;
  }

  if (items.length === 0) {
    const empty = el('p', {
      className: 'muted',
      text: 'No menu items yet. Add one above.',
      style: 'text-align: center; padding: var(--space-5) 0; margin: 0;',
    });
    root.appendChild(empty);
    return;
  }
  for (const item of items) root.appendChild(renderMenuItem(item, cats));
}

function renderMenuItem(item, cats) {
  // Thumbnail
  const img = el('img', {
    className: 'menu-item-thumb',
    src: item.image_path || '/admin/placeholder.svg',
    alt: item.name,
    onerror: (e) => { e.target.src = '/admin/placeholder.svg'; },
  });

  // Hidden file input + Image button
  const upload = el('input', {
    type: 'file',
    accept: 'image/png,image/jpeg,image/webp',
    style: 'display: none;',
  });
  upload.onchange = async () => {
    const f = upload.files[0];
    if (!f) return;
    try {
      const fd = new FormData();
      fd.append('file', f);
      const up = await fetch('/api/admin/upload', { method: 'POST', body: fd }).then(async (r) => {
        if (r.status === 401) { showLogin(); throw new Error('unauthorized'); }
        if (!r.ok) throw new Error((await r.json()).error || `HTTP ${r.status}`);
        return r.json();
      });
      await api(`/api/admin/menu-items/${item.id}`, {
        method: 'PUT',
        body: JSON.stringify({ image_path: up.path }),
      });
      toast('Image updated', 'success');
      await refreshMenuItems();
    } catch (e) {
      if (e.message !== 'unauthorized') toast(e.message, 'error');
    }
  };

  // Editable fields
  const name = el('input', {
    type: 'text',
    value: item.name,
    className: 'input menu-item-name',
    placeholder: 'Item name',
  });

  const price = el('input', {
    type: 'number',
    step: '0.01',
    min: '0',
    value: item.price,
    className: 'input menu-item-price',
    placeholder: 'Price',
  });

  const cat = el('select', { className: 'input menu-item-cat' });
  cat.appendChild(el('option', { value: '', text: 'Uncategorized' }));
  for (const c of cats) {
    cat.appendChild(el('option', {
      value: String(c.id),
      text: c.name,
      selected: c.id === item.category_id,
    }));
  }

  const availBadge = el('span', {
    className: `badge ${item.is_available ? 'badge-active' : 'badge-inactive'}`,
    text: item.is_available ? 'Available' : 'Unavailable',
  });

  const fields = el('div', { className: 'menu-item-fields' }, [
    el('div', { className: 'menu-item-line' }, [name, price]),
    el('div', { className: 'menu-item-line' }, [cat, availBadge]),
  ]);

  // Actions
  const uploadBtn = el('button', {
    className: 'btn btn-sm',
    onclick: () => upload.click(),
  }, [makeIcon('image'), document.createTextNode(t('admin.btn_image'))]);

  const customizeBtn = el('button', {
    className: 'btn btn-sm',
    onclick: () => openOptionsModal(item.id, item.name),
  }, [makeIcon('settings'), document.createTextNode(t('admin.btn_customize'))]);

  const saveBtn = el('button', {
    className: 'btn btn-sm',
    onclick: async () => {
      try {
        await api(`/api/admin/menu-items/${item.id}`, {
          method: 'PUT',
          body: JSON.stringify({
            name: name.value.trim(),
            price: Number(price.value),
            category_id: cat.value === '' ? null : Number(cat.value),
          }),
        });
        toast('Item saved', 'success');
        await refreshMenuItems();
      } catch (e) {
        if (e.message !== 'unauthorized') toast(e.message, 'error');
      }
    },
  }, [makeIcon('check'), document.createTextNode(t('admin.btn_save'))]);

  const availBtn = el('button', {
    className: 'btn btn-sm',
    onclick: async () => {
      try {
        await api(`/api/admin/menu-items/${item.id}`, {
          method: 'PUT',
          body: JSON.stringify({ is_available: item.is_available ? 0 : 1 }),
        });
        toast(item.is_available ? 'Marked unavailable' : 'Marked available', 'success');
        await refreshMenuItems();
      } catch (e) {
        if (e.message !== 'unauthorized') toast(e.message, 'error');
      }
    },
  }, [
    makeIcon(item.is_available ? 'x-circle' : 'check-circle'),
    document.createTextNode(item.is_available ? t('admin.btn_unavailable') : t('admin.btn_available')),
  ]);

  const delBtn = el('button', {
    className: 'btn btn-sm btn-danger',
    onclick: async () => {
      if (!confirm(t('admin.item_delete_confirm', { name: item.name }))) return;
      try {
        await api(`/api/admin/menu-items/${item.id}`, { method: 'DELETE' });
        toast('Item deleted', 'success');
        await refreshMenuItems();
      } catch (e) {
        if (e.message !== 'unauthorized') toast(e.message, 'error');
      }
    },
  }, [makeIcon('trash'), document.createTextNode(t('admin.btn_delete'))]);

  const actions = el('div', { className: 'menu-item-actions' }, [
    uploadBtn, customizeBtn, saveBtn, availBtn, delBtn,
  ]);

  return el('div', { className: 'menu-item-row' }, [img, fields, actions, upload]);
}

$('add-item').onclick = async () => {
  const name = $('new-item-name').value.trim();
  const priceStr = $('new-item-price').value;
  const price = Number(priceStr);
  const catVal = $('new-item-category').value;
  const fileInput = $('new-item-image');
  const file = fileInput.files[0];
  $('add-item-error').textContent = '';

  if (!name) { $('add-item-error').textContent = t('admin.name_required'); return; }
  if (!priceStr || !Number.isFinite(price) || price < 0) {
    $('add-item-error').textContent = t('admin.price_invalid'); return;
  }

  try {
    let image_path = null;
    if (file) {
      const fd = new FormData();
      fd.append('file', file);
      const up = await fetch('/api/admin/upload', { method: 'POST', body: fd }).then(async (r) => {
        if (r.status === 401) { showLogin(); throw new Error('unauthorized'); }
        if (!r.ok) throw new Error((await r.json()).error || `HTTP ${r.status}`);
        return r.json();
      });
      image_path = up.path;
    }
    await api('/api/admin/menu-items', {
      method: 'POST',
      body: JSON.stringify({ name, price, category_id: catVal === '' ? null : Number(catVal), image_path }),
    });
    toast(`Item "${name}" added`, 'success');
    $('new-item-name').value = '';
    $('new-item-price').value = '';
    fileInput.value = '';
    await refreshMenuItems();
  } catch (e) {
    if (e.message !== 'unauthorized') $('add-item-error').textContent = e.message;
  }
};

// ---------- Dashboard ----------

async function refreshDashboard() {
  try {
    const d = await api('/api/admin/dashboard');

    const completed = $('dash-completed');
    const progress  = $('dash-progress');
    const sales     = $('dash-sales');
    const avg       = $('dash-avg');

    if (completed) completed.textContent = d.orders_completed;
    if (progress)  progress.textContent  = d.orders_in_progress;
    if (sales)     sales.textContent     = d.sales_completed.toFixed(2);
    if (avg)       avg.textContent       = d.avg_order_value.toFixed(2);

    const updated = $('dash-updated');
    if (updated) {
      const timeStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      updated.textContent = t('admin.updated_at', { time: timeStr });
    }

    const root = $('dash-top');
    if (!root) return;
    root.replaceChildren();

    if (d.top_items.length === 0) {
      const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      icon.setAttribute('class', 'empty-state-icon');
      const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
      use.setAttribute('href', '/shared/icons.svg#utensils');
      icon.appendChild(use);

      const p = el('p', { className: 'muted', text: t('admin.no_items_today') });
      root.appendChild(icon);
      root.appendChild(p);
      return;
    }

    d.top_items.forEach((it, idx) => {
      root.appendChild(el('div', { className: 'top-item' }, [
        el('span', { className: 'top-item-rank', text: String(idx + 1) }),
        el('span', { className: 'top-item-name', text: it.name }),
        el('span', { className: 'top-item-qty', text: `${it.qty}×` }),
        el('span', { className: 'top-item-revenue', text: it.revenue.toFixed(2) }),
      ]));
    });
  } catch (e) {
    if (e.message !== 'unauthorized') {
  console.warn('dashboard failed', e);
  const root = $('dash-top');
  if (root) root.replaceChildren(el('p', { className: 'muted', text: e.message || t('admin.dashboard_load_failed') }));
}
  }
}

// ---------- Live orders ----------

function updateLiveBadge(count) {
  const badge = $('live-badge');
  if (!badge) return;
  if (count > 0) { badge.textContent = String(count); badge.style.display = 'inline-block'; }
  else { badge.style.display = 'none'; }
}

async function refreshLiveBadgeOnly() {
  try {
    const res = await fetch('/api/kitchen/orders');
    if (!res.ok) return;
    const orders = await res.json();
    updateLiveBadge(orders.length);
  } catch {}
}

async function refreshLive() {
  const root = $('live-list');
  if (!root) return;

  try {
    const res = await fetch('/api/kitchen/orders');
    if (res.status === 401) return;
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const orders = await res.json();

    liveOrdersCache = orders;
    updateLiveBadge(orders.length);

    const countEl = $('live-count');
    if (countEl) {
      countEl.textContent = orders.length === 0
        ? 'No active orders'
        : `${orders.length} active order${orders.length === 1 ? '' : 's'}`;
    }

    root.replaceChildren();

    if (orders.length === 0) {
      root.appendChild(el('p', {
        className: 'muted',
        text: 'No active orders.',
        style: 'text-align: center; padding: var(--space-6) 0; margin: 0;',
      }));
      return;
    }

    if (!selectedLiveOrderId || !orders.find((o) => o.id === selectedLiveOrderId)) {
      selectedLiveOrderId = orders[0].id;
    }

    for (const o of orders) {
      const statusClass = `live-order-status--${o.status}`;
      const rowClass = `live-order live-order--${o.status}${o.id === selectedLiveOrderId ? ' is-selected' : ''}`;

      const head = el('div', { className: 'live-order-head' }, [
        el('span', { className: 'live-order-table', text: `Table ${o.table_number}` }),
        el('span', { className: `live-order-status ${statusClass}`, text: o.status }),
      ]);

      const itemsSummary = o.items.map((it) => `${it.qty}× ${it.name_snapshot}`).join(', ');

      const main = el('div', { className: 'live-order-main' }, [
        head,
        el('div', { className: 'live-order-items', text: itemsSummary, title: itemsSummary }),
      el('div', {
          className: `live-order-payment live-order-payment--${o.payment_status === 'paid' ? 'paid' : 'unpaid'}`,
          text: formatPaymentSummary(o),
        }),
      ]);

      const total = el('div', { className: 'live-order-total', text: o.total.toFixed(2) });

      const actions = el('div', { className: 'live-order-actions' });
      if (o.status === 'placed') {
        actions.appendChild(el('button', {
          className: 'btn btn-sm btn-primary',
          onclick: (e) => { e.stopPropagation(); confirmOrder(o.id); },
        }, [makeIcon('check'), document.createTextNode(t('admin.btn_confirm'))]));
      }
      if (o.status === 'preparing' || o.status === 'ready') {
        actions.appendChild(el('button', {
          className: 'btn btn-sm btn-primary',
          onclick: (e) => { e.stopPropagation(); serveOrder(o.id); },
        }, [makeIcon('check-circle'), document.createTextNode(t('admin.btn_serve'))]));
      }
      actions.appendChild(el('button', {
        className: 'btn btn-sm btn-danger',
        onclick: (e) => { e.stopPropagation(); rejectOrder(o.id); },
      }, [makeIcon('close', 'icon-sm')]));

      const orderIdEl = el('div', { className: 'live-order-id', text: `#${o.id}` });

      const row = el('div', { className: rowClass }, [
        orderIdEl, main, total, actions,
      ]);
      row.onclick = () => {
        selectedLiveOrderId = o.id;
        refreshLive();
      };
      root.appendChild(row);
    }
  } catch (e) {
    if (e.message !== 'unauthorized') {
      root.replaceChildren(el('p', { className: 'error', text: t('admin.error_prefix', { msg: e.message }) }));
    }
  }
}

async function confirmOrder(id) {
  const o = liveOrdersCache.find((x) => x.id === id);
  if (!o) return;
  if (o.status !== 'placed') { toast(t('admin.order_already_status', { id, status: o.status }), 'warn'); return; }
  try {
    await api(`/api/kitchen/orders/${id}`, { method: 'PATCH', body: JSON.stringify({ status: 'preparing' }) });
    toast(t('admin.order_confirmed', { id }), 'success');
    await refreshLive();
    refreshDashboard();
  } catch (e) { if (e.message !== 'unauthorized') toast(e.message, 'error'); }
}

async function serveOrder(id) {
  const o = liveOrdersCache.find((x) => x.id === id);
  if (!o) return;
  if (o.status !== 'preparing' && o.status !== 'ready') { toast(t('admin.order_cannot_serve', { id, status: o.status }), 'warn'); return; }
  try {
    await api(`/api/kitchen/orders/${id}`, { method: 'PATCH', body: JSON.stringify({ status: 'served' }) });
    toast(t('admin.order_served', { id }), 'success');
    await refreshLive();
    refreshDashboard();
  } catch (e) { if (e.message !== 'unauthorized') toast(e.message, 'error'); }
}

async function rejectOrder(id) {
  const o = liveOrdersCache.find((x) => x.id === id);
  if (!o) return;
  if (!confirm(t('admin.order_reject_confirm', { id }))) return;
  try {
    await api(`/api/kitchen/orders/${id}`, { method: 'PATCH', body: JSON.stringify({ status: 'cancelled' }) });
    toast(t('admin.order_rejected', { id }), 'warn');
    await refreshLive();
    refreshDashboard();
  } catch (e) { if (e.message !== 'unauthorized') toast(e.message, 'error'); }
}

function moveLiveSelection(delta) {
  if (liveOrdersCache.length === 0) return;
  const idx = liveOrdersCache.findIndex((o) => o.id === selectedLiveOrderId);
  const next = (idx + delta + liveOrdersCache.length) % liveOrdersCache.length;
  selectedLiveOrderId = liveOrdersCache[next].id;
  refreshLive();
}

// ---------- Order history ----------

function formatPaymentSummary(o) {
const methodLabels = {
mmqr: t('admin.method_mmqr'),
kpay: t('admin.method_kpay'),
wavepay: t('admin.method_wavepay'),
ayapay: t('admin.method_ayapay'),
counter: t('admin.method_counter'),
cash: t('admin.method_cash'),
};
const statusText =
o.payment_status === 'paid'
  ? t('admin.paid')
  : o.payment_status === 'pending_payment'
    ? t('admin.pending_payment')
    : (o.payment_status ? String(o.payment_status) : t('admin.unpaid'));
const methodText = o.payment_method
? (methodLabels[o.payment_method] || String(o.payment_method).toUpperCase())
: '';
const parts = [statusText];
if (methodText) parts.push(methodText);
if (o.payment_ref) parts.push(`Ref: ${o.payment_ref}`);
return parts.join(' • ');
}

async function loadHistory(from, to) {
  const msg = $('hist-summary');
  const root = $('hist-list');
  if (!msg || !root) return;

  msg.textContent = t('admin.loading');
  root.replaceChildren();

  const params = new URLSearchParams();
  if (from) params.set('from', from);
  if (to) params.set('to', to);
  params.set('limit', '500');

  try {
    const data = await api(`/api/admin/orders?${params.toString()}`);

    const count = data.total_count;
    const sum = Number(data.total_sum || 0).toFixed(2);
    msg.textContent = count === 0
      ? 'No orders in this range'
      : `${count} order${count === 1 ? '' : 's'} · ${sum} total`;

    if (data.orders.length === 0) {
      root.appendChild(el('div', {
        className: 'history-empty',
        text: 'No orders in this range.',
      }));
      return;
    }

    const header = el('div', { className: 'history-header' }, [
  el('div', { className: 'history-col history-col-order', text: 'Order & Payment' }),
  el('div', { className: 'history-col history-col-status', text: 'Status & Date' }),
  el('div', { className: 'history-col history-col-items', text: 'Items & Notes' }),
  el('div', { className: 'history-col history-col-total', text: 'Total' }),
]);
root.appendChild(header);

for (const o of data.orders) {
  const dt = new Date(String(o.created_at || '').replace(' ', 'T') + 'Z');
  const dateStr = isNaN(dt.getTime()) ? String(o.created_at || '') : dt.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  const timeStr = isNaN(dt.getTime()) ? '' : dt.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false });
  const whenStr = [dateStr, timeStr].filter(Boolean).join(' · ');

  const statusClass =
    o.status === 'served'    ? 'badge-active' :
    o.status === 'cancelled' ? 'badge-inactive' :
    o.status === 'preparing' || o.status === 'ready' ? 'badge-busy' :
    'badge-idle';

  const payBadgeClass = o.payment_status === 'paid' ? 'badge-active' : 'badge-idle';
  const items = Array.isArray(o.items) ? o.items : [];
  const totalQty = items.reduce((acc, it) => acc + (Number(it.qty) || 0), 0);
  const paySummary = formatPaymentSummary(o);

  const itemNodes = [];
  for (const it of items) {
    const unitPrice = Number(it.price_snapshot || 0);
    const lineTotal = (unitPrice * (Number(it.qty) || 1)).toFixed(2);
    const optList = Array.isArray(it.options) && it.options.length > 0
      ? it.options.map((opt) => (opt.group_name_snapshot ? `${opt.group_name_snapshot}: ${opt.choice_name_snapshot}` : opt.choice_name_snapshot)).join(' · ')
      : '';

    const itemChildren = [
      el('span', { className: 'history-item-main', text: `${it.qty}× ${it.name_snapshot}` }),
      el('span', { className: 'history-item-price', text: ` ${lineTotal}` }),
    ];
    if (optList) {
      itemChildren.push(el('div', { className: 'history-item-meta', text: optList }));
    }
    if (it.notes) {
      itemChildren.push(el('div', { className: 'history-item-meta', text: `Note: ${it.notes}` }));
    }

    itemNodes.push(el('div', { className: 'history-item-detail' }, itemChildren));
  }

  if (o.notes) {
    itemNodes.push(el('div', {
      className: 'history-order-note',
      text: `Order note: ${o.notes}`,
    }));
  }

  if (o.paid_at) {
    itemNodes.push(el('div', {
      className: 'history-paid-at',
      text: `Paid: ${o.paid_at}`,
    }));
  }

  const row = el('div', { className: 'history-row' }, [
    el('div', { className: 'history-col history-col-order' }, [
      el('div', { className: 'history-order-id', text: `#${o.id} · Table ${o.table_number}` }),
      el('div', { className: 'history-order-payment' }, [
        el('span', { className: `badge ${payBadgeClass}`, text: paySummary }),
      ]),
    ]),
    el('div', { className: 'history-col history-col-status' }, [
      el('span', { className: `badge ${statusClass}`, text: o.status }),
      el('div', { className: 'history-date-sub', text: whenStr }),
    ]),
    el('div', { className: 'history-col history-col-items' }, [
      el('div', { className: 'history-items-count', text: `${totalQty} item${totalQty === 1 ? '' : 's'}` }),
      ...itemNodes,
    ]),
    el('div', { className: 'history-col history-col-total', text: Number(o.total).toFixed(2) }),
  ]);
  root.appendChild(row);
}
  } catch (e) {
    if (e.message === 'unauthorized') return;
    msg.textContent = t('admin.lowercase_error', { msg: e.message });
  }
}

function wireHistory() {
  const presetEl = $('hist-preset');
  const todayBtn = $('hist-today');
  if (!presetEl && !todayBtn) return;

  const today = new Date();
  const weekAgo = new Date(today); weekAgo.setDate(today.getDate() - 7);
  const monthAgo = new Date(today); monthAgo.setDate(today.getDate() - 30);

  const setDates = (from, to) => {
    const f = $('hist-from');
    const t = $('hist-to');
    if (f) f.value = from || '';
    if (t) t.value = to || '';
  };

  const applyPreset = (val) => {
    if (val === 'today') {
      const s = ymd(today);
      setDates(s, s);
      loadHistory(s, s);
    } else if (val === 'week') {
      const f = ymd(weekAgo), t = ymd(today);
      setDates(f, t);
      loadHistory(f, t);
    } else if (val === 'month') {
      const f = ymd(monthAgo), t = ymd(today);
      setDates(f, t);
      loadHistory(f, t);
    } else if (val === 'all') {
      setDates('', '');
      loadHistory('', '');
    }
  };

  if (presetEl) {
    presetEl.onchange = () => {
      applyPreset(presetEl.value);
    };
  }

  if (todayBtn) todayBtn.onclick = () => applyPreset('today');
  if ($('hist-week')) $('hist-week').onclick = () => applyPreset('week');
  if ($('hist-month')) $('hist-month').onclick = () => applyPreset('month');
  if ($('hist-all')) $('hist-all').onclick = () => applyPreset('all');

  $('hist-from')?.addEventListener('change', () => {
    if (presetEl) presetEl.value = 'custom';
  });
  $('hist-to')?.addEventListener('change', () => {
    if (presetEl) presetEl.value = 'custom';
  });

  const applyBtn = $('hist-apply');
  if (applyBtn) {
    applyBtn.onclick = () => {
      const f = $('hist-from')?.value || '';
      const t = $('hist-to')?.value || '';
      loadHistory(f, t);
    };
  }

  const refreshBtn = $('hist-refresh');
  if (refreshBtn) {
    refreshBtn.onclick = () => {
      const f = $('hist-from')?.value || '';
      const t = $('hist-to')?.value || '';
      loadHistory(f, t);
    };
  }

  const s = ymd(today);
  setDates(s, s);
  if (presetEl) presetEl.value = 'today';
  loadHistory(s, s);
}

// ---------- Settings ----------

let lastLoadedSettings = null;

function applySettingsToForm(s) {
  lastLoadedSettings = {
    restaurant_name: s.restaurant_name || 'My Restaurant',
    currency: s.currency || 'MMK',
    default_language: s.default_language || 'en',
    demo_payment_enabled: s.demo_payment_enabled === '1' ? '1' : '0',
    enabled_payment_methods: s.enabled_payment_methods || 'mmqr,kpay,wavepay,ayapay,counter',
    receipt_footer: s.receipt_footer || '',
  };

  const nameEl = $('setting-restaurant-name');
  const currEl = $('setting-currency');
  const langEl = $('setting-default-language');
  const demoCb = $('setting-demo-payment');
  const footerInput = $('setting-receipt-footer');

  if (nameEl) nameEl.value = lastLoadedSettings.restaurant_name;
  if (currEl) currEl.value = lastLoadedSettings.currency;
  if (langEl) {
    const val = lastLoadedSettings.default_language;
    if (!Array.from(langEl.options).some((opt) => opt.value === val)) {
      langEl.appendChild(el('option', { value: val, text: val }));
    }
    langEl.value = val;
  }
  if (demoCb) demoCb.checked = lastLoadedSettings.demo_payment_enabled === '1';

  const enabledSet = new Set(
    String(lastLoadedSettings.enabled_payment_methods)
      .split(',')
      .map((x) => x.trim().toLowerCase())
      .filter(Boolean)
  );
  document.querySelectorAll('.pay-method-cb').forEach((cb) => {
    cb.checked = enabledSet.has(cb.value.toLowerCase());
  });

  if (footerInput) footerInput.value = lastLoadedSettings.receipt_footer;

  const brand = $('brand-name');
  if (brand) brand.textContent = lastLoadedSettings.restaurant_name;

  updateSettingsPreview();
}

function updateSettingsPreview() {
  const preview = $('settings-preview');
  if (!preview) return;
  const name = ($('setting-restaurant-name')?.value || '').trim() || 'My Restaurant';
  const currency = ($('setting-currency')?.value || '').trim() || 'MMK';
  const lang = $('setting-default-language')?.value || 'en';
  const demoOn = Boolean($('setting-demo-payment')?.checked);
  const methods = Array.from(document.querySelectorAll('.pay-method-cb'))
    .filter((cb) => cb.checked)
    .map((cb) => cb.value.toUpperCase());
  const footer = ($('setting-receipt-footer')?.value || '').trim();

  preview.textContent =
    `${name} · ${currency} · Lang: ${lang} · Checkout pay: ${demoOn ? 'Required' : 'Optional'} · ` +
    `Methods: ${methods.length ? methods.join(', ') : 'None'}` +
    (footer ? ` · Footer: "${footer}"` : '');
}

async function refreshSettings() {
  try {
    const s = await api('/api/admin/settings');
    applySettingsToForm(s);
  } catch (e) {
    if (e.message !== 'unauthorized') console.warn('settings load failed', e);
  }
}

async function saveSettings() {
  const msg = $('settings-message');
  msg.textContent = '';
  msg.style.color = '#888';

  const demoEnabled = Boolean($('setting-demo-payment')?.checked);
  const selectedMethods = Array.from(document.querySelectorAll('.pay-method-cb'))
    .filter((cb) => cb.checked)
    .map((cb) => cb.value);

  if (demoEnabled && selectedMethods.length === 0) {
    const errText = 'Select at least one payment method when checkout payment is required.';
    msg.textContent = errText;
    msg.style.color = '#b02a37';
    toast(errText, 'error');
    return;
  }

  const payload = {
    restaurant_name: ($('setting-restaurant-name')?.value || '').trim(),
    currency: ($('setting-currency')?.value || '').trim(),
    default_language: ($('setting-default-language')?.value || '').trim(),
    demo_payment_enabled: demoEnabled ? '1' : '0',
    enabled_payment_methods: selectedMethods.join(','),
    receipt_footer: ($('setting-receipt-footer')?.value || '').trim(),
  };

  try {
    const saved = await api('/api/admin/settings', { method: 'PUT', body: JSON.stringify(payload) });
    applySettingsToForm(saved);
    msg.textContent = t('admin.settings_saved');
    msg.style.color = '#155724';
    toast('Settings saved', 'success');
  } catch (e) {
    if (e.message === 'unauthorized') return;
    msg.textContent = e.message;
    msg.style.color = '#b02a37';
    toast(e.message, 'error');
  }
}

document.addEventListener('DOMContentLoaded', () => {
  $('reset-settings')?.addEventListener('click', () => {
    if (lastLoadedSettings) {
      applySettingsToForm(lastLoadedSettings);
      const msg = $('settings-message');
      if (msg) {
        msg.textContent = t('admin.settings_reset');
        msg.style.color = '#888';
      }
    }
  });

  ['setting-restaurant-name', 'setting-currency', 'setting-default-language', 'setting-demo-payment', 'setting-receipt-footer'].forEach((id) => {
    $(id)?.addEventListener('input', updateSettingsPreview);
    $(id)?.addEventListener('change', updateSettingsPreview);
  });

  document.querySelectorAll('.pay-method-cb').forEach((cb) => {
    cb.addEventListener('change', updateSettingsPreview);
  });
});

// ---------- Security ----------

async function changePin(target) {
  const current_pin = $('current-pin').value.trim();
  const new_pin = target === 'admin' ? $('new-admin-pin').value.trim() : $('new-kitchen-pin').value.trim();
  const msg = $('security-message');
  msg.textContent = '';
  msg.style.color = '#888';
  try {
    await api('/api/admin/auth/change-pin', { method: 'POST', body: JSON.stringify({ current_pin, target, new_pin }) });
    $('current-pin').value = '';
    $('new-admin-pin').value = '';
    $('new-kitchen-pin').value = '';
    msg.textContent = t('admin.pin_changed', { target });
    msg.style.color = '#155724';
    toast(`${target} PIN changed`, 'success');
  } catch (e) {
    if (e.message === 'unauthorized') return;
    msg.textContent = e.message;
    msg.style.color = '#b02a37';
    toast(e.message, 'error');
  }
}

// ---------- Tabs ----------

function showTab(name) {
  if (!PAGE_TITLES[name]) name = 'dashboard';
  document.querySelectorAll('.tab').forEach((tb) => tb.classList.toggle('active', tb.dataset.tab === name));
  document.querySelectorAll('.panel').forEach((p) => p.classList.toggle('active', p.dataset.panel === name));
  const title = $('page-title');
  if (title) title.textContent = t(PAGE_TITLES[name]);
  if (window.location.hash !== '#' + name) history.replaceState(null, '', '#' + name);
  const sb = $('sidebar');
  if (sb) sb.classList.remove('open');

  if (name === 'live') refreshLive();
  else if (name === 'dashboard') refreshDashboard();
  else if (name === 'tables') refresh();
  else if (name === 'sessions') refreshSessions();
  else if (name === 'menu') { refreshCategories(); refreshMenuItems(); }
  else if (name === 'settings') refreshSettings();
}

function refreshActiveTab() {
  const active = document.querySelector('.tab.active')?.dataset.tab;
  if (!active) return;
  if (active === 'dashboard') refreshDashboard();
  else if (active === 'tables') refresh();
  else if (active === 'menu') { refreshCategories(); refreshMenuItems(); }
  else if (active === 'live') refreshLive();
  else if (active === 'settings') refreshSettings();
  toast('Refreshed', 'info');
}

// ---------- Help modal ----------

function openHelp() {
  const url = `${window.location.origin}/kitchen/`;
  const h = $('help-kitchen-url');
  if (h) h.textContent = url;
  $('help-modal')?.classList.add('open');
}
function closeHelp() { $('help-modal')?.classList.remove('open'); }

// ---------- Keyboard shortcuts ----------

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    closeHelp();
    $('sidebar')?.classList.remove('open');
    if (isTyping(document.activeElement)) document.activeElement.blur();
    return;
  }
  if (isTyping(e.target)) return;
  if (!isLoggedIn) return;

  const activeTab = document.querySelector('.tab.active')?.dataset.tab;

  if (activeTab === 'live') {
    if (e.key === 'ArrowDown' || e.key === 'j' || e.key === 'J') { e.preventDefault(); moveLiveSelection(1); return; }
    if (e.key === 'ArrowUp' || e.key === 'k' || e.key === 'K') { e.preventDefault(); moveLiveSelection(-1); return; }
    if (e.key === 'c' || e.key === 'C' || e.key === 'Enter') {
      e.preventDefault();
      if (selectedLiveOrderId) confirmOrder(selectedLiveOrderId); else toast(t('admin.no_order_selected'), 'warn');
      return;
    }
    if (e.key === 's' || e.key === 'S') {
      e.preventDefault();
      if (selectedLiveOrderId) serveOrder(selectedLiveOrderId); else toast(t('admin.no_order_selected'), 'warn');
      return;
    }
    if (e.key === 'x' || e.key === 'X') {
      e.preventDefault();
      if (selectedLiveOrderId) rejectOrder(selectedLiveOrderId); else toast(t('admin.no_order_selected'), 'warn');
      return;
    }
  }

  if (e.key === '?' || (e.shiftKey && e.key === '/')) { e.preventDefault(); openHelp(); return; }
  const n = parseInt(e.key, 10);
  if (n >= 1 && n <= TAB_ORDER.length) { showTab(TAB_ORDER[n - 1]); return; }
  if (e.key === 'r' || e.key === 'R') { e.preventDefault(); refreshActiveTab(); }
});

// ---------- Socket.IO ----------

let adminSocket = null;

function updateAdminLiveDot(state) {
  const dot = document.getElementById('admin-live-dot');
  if (!dot) return;
  dot.classList.remove('live', 'polling');
  if (state === 'live') {
    dot.classList.add('live');
    dot.title = t('admin.live_status_live');
  } else if (state === 'polling') {
    dot.classList.add('polling');
    dot.title = t('admin.live_status_polling');
  } else {
    dot.title = t('admin.live_status_connecting');
  }
}

function connectAdminSocket() {
  if (adminSocket) return;
  if (typeof io !== 'function') {
    console.warn('[admin socket] io client not loaded');
    updateAdminLiveDot('polling');
    return;
  }

  adminSocket = io({
    path: '/socket.io/',
    withCredentials: true,
    transports: ['websocket', 'polling'],
  });

  adminSocket.on('connected', (data) => {
    console.log('[admin socket] connected, scope:', data?.scope);
    updateAdminLiveDot('live');
    refreshLive();
    refreshDashboard();
    refreshLiveBadgeOnly();
  });

const ADMIN_PAYMENT_LABELS = {
  mmqr: 'MMQR',
  kpay: 'KBZPay',
  wavepay: 'Wave Pay',
  ayapay: 'AYA Pay',
  counter: 'Counter Pay',
};

function showAdminLiveToast(msg) {
  let elToast = document.getElementById('admin-live-toast');
  if (!elToast) {
    elToast = document.createElement('div');
    elToast.id = 'admin-live-toast';
    elToast.style.cssText = [
      'position:fixed;right:18px;bottom:18px;z-index:9999;',
      'background:#0a58ca;color:#fff;padding:10px 15px;border-radius:10px;',
      'box-shadow:0 8px 24px rgba(10,88,202,0.25);font-size:0.88rem;font-weight:600;',
      'max-width:360px;transition:opacity 0.25s ease;'
    ].join('');
    document.body.appendChild(elToast);
  }
  elToast.textContent = msg;
  elToast.style.opacity = '1';
  clearTimeout(elToast._timer);
  elToast._timer = setTimeout(() => {
    elToast.style.opacity = '0';
  }, 4200);
}

  adminSocket.on('order:new', (payload) => {
    console.log('[admin socket] order:new', payload?.order?.id);
    const method = payload?.payment?.method || payload?.order?.payment_method;
    const pLabel = method ? (ADMIN_PAYMENT_LABELS[method] || method.replace(/_demo$/i, '').toUpperCase()) : null;
    const oid = payload?.order?.id;
    if (oid) {
      showAdminLiveToast(
        pLabel
          ? `Order #${oid} confirmed & paid via ${pLabel}`
          : `New Order #${oid} received`
      );
    }
    refreshLive();
    refreshDashboard();
    refreshLiveBadgeOnly();
      refreshSessions();
  });

  adminSocket.on('order:updated', (payload) => {
    console.log('[admin socket] order:updated', payload?.order?.id || payload?.orderId);
    refreshLive();
    refreshDashboard();
    refreshLiveBadgeOnly();
      refreshSessions();
  });
    adminSocket.on('table:activity', (payload) => {
      console.log('[admin socket] table:activity', payload?.tableId);
      refreshSessions();
    });


  adminSocket.on('session:cleared', (payload) => {
    console.log('[admin socket] session:cleared', payload?.tableId);
    refreshLive();
    refreshDashboard();
    refreshLiveBadgeOnly();
    refresh();
  });

  adminSocket.on('disconnect', (reason) => {
    console.log('[admin socket] disconnected:', reason);
    updateAdminLiveDot('polling');
  });

  adminSocket.on('connect_error', (err) => {
    console.warn('[admin socket] connect_error:', err.message);
    updateAdminLiveDot('polling');
  });

  adminSocket.io.on('reconnect', () => {
    console.log('[admin socket] reconnected');
    updateAdminLiveDot('live');
    refreshLive();
    refreshDashboard();
    refreshLiveBadgeOnly();
      refreshSessions();
  });
}

function disconnectAdminSocket() {
  if (adminSocket) {
    adminSocket.disconnect();
    adminSocket = null;
  }
  updateAdminLiveDot('polling');
}

// ---------- Boot ----------

function wireTabs() {
  document.querySelectorAll('.tab').forEach((tb) => {
    tb.onclick = () => showTab(tb.dataset.tab);
  });
  const initial = (window.location.hash || '#dashboard').slice(1);
  showTab(PAGE_TITLES[initial] ? initial : 'dashboard');
}

function wireButtons() {
  $('pin-submit').onclick = login;
  $('pin-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') login(); });
  $('logout-btn').onclick = logout;

  const btnMenu = $('menu-toggle');
  if (btnMenu) btnMenu.onclick = () => $('sidebar')?.classList.toggle('open');

  const btnHelp = $('help-btn');
  if (btnHelp) btnHelp.onclick = openHelp;
  const btnHelpClose = $('help-close');
  if (btnHelpClose) btnHelpClose.onclick = closeHelp;
  $('help-modal')?.addEventListener('click', (e) => { if (e.target.id === 'help-modal') closeHelp(); });

  const btnAdminPin = $('change-admin-pin');
  if (btnAdminPin) btnAdminPin.onclick = () => changePin('admin');
  const btnKitchenPin = $('change-kitchen-pin');
  if (btnKitchenPin) btnKitchenPin.onclick = () => changePin('kitchen');
  const btnSaveSettings = $('save-settings');
  if (btnSaveSettings) btnSaveSettings.onclick = saveSettings;
  const dashBtn = $('dash-refresh');
  if (dashBtn) dashBtn.onclick = () => refreshDashboard();

  const btnPrintSel = $('print-selected');
  if (btnPrintSel) {
    btnPrintSel.onclick = () => {
      const ids = getSelectedTableIds();
      if (ids.length === 0) return;
      const printUrl = `/admin/print.html?ids=${ids.map((x) => encodeURIComponent(String(x))).join(',')}`;
      const win = window.open(printUrl, '_blank');
      if (!win) window.location.href = printUrl;
    };
  }
}

async function loadApp() {
  try {
    await Promise.all([
      refresh(),
      refreshCategories(),
      refreshMenuItems(),
      refreshSettings(),
      refreshDashboard(),
    ]);
    wireHistory();
    refreshLiveBadgeOnly();
  } catch (e) {
    if (e.message !== 'unauthorized') {
      console.error('loadApp error', e);
      toast('Failed to load: ' + e.message, 'error');
    }
  }
}

async function boot() {
  await initI18n();
  applyTranslations();

  const langSel = $('lang-select-admin');
  if (langSel) {
    langSel.value = getLang();
    langSel.addEventListener('change', async (e) => {
      await setLang(e.target.value);
      await Promise.allSettled([
        refresh(),
        refreshCategories(),
        refreshMenuItems(),
        refreshLive(),
      ]);
      const active = document.querySelector('.tab.active')?.dataset.tab || 'dashboard';
      const title = $('page-title');
      if (title) title.textContent = t(PAGE_TITLES[active]);
    });
  }

  wireTabs();
  wireButtons();

  const res = await fetch('/api/admin/tables');
  if (res.ok) {
    showApp();
    connectAdminSocket();
    loadApp();
  } else {
    showLogin();
  }

  setInterval(refreshLiveBadgeOnly, 60000); // 60s safety net
  setInterval(() => {
    const active = document.querySelector('.tab.active');
    if (!active) return;
    const tab = active.dataset.tab;
    if (tab === 'live') refreshLive();
    if (tab === 'dashboard') refreshDashboard();
  }, 30000); // 30s safety net — socket is primary
}

// Wire the close-x button for the options modal
$('options-modal-close')?.addEventListener('click', closeOptionsModal);

boot();

// ---------- Menu item options modal ----------

let draftOptions = [];
let currentModalItemId = null;
let currentModalItemName = '';

async function openOptionsModal(itemId, itemName) {
  currentModalItemId = itemId;
  currentModalItemName = itemName;
  draftOptions = [];

  try {
    const res = await api(`/api/admin/menu-items/${itemId}/options`);
    draftOptions = (res.groups || []).map((g) => ({
      name: g.name,
      is_required: Boolean(g.is_required),
      is_single_choice: Boolean(g.is_single_choice),
      choices: (g.choices || []).map((c) => ({
        name: c.name,
        is_default: Boolean(c.is_default),
      })),
    }));
  } catch (e) {
    if (e.message === 'unauthorized') return;
    toast('Failed to load options: ' + e.message, 'error');
    return;
  }

  renderOptionsModal();
  $('options-modal').classList.add('open');
}

function closeOptionsModal() {
  $('options-modal').classList.remove('open');
  draftOptions = [];
  currentModalItemId = null;
  currentModalItemName = '';
}

function renderOptionsModal() {
  const body = $('options-modal-body');
  const nameEl = $('options-modal-item-name');
  if (!body) return;

  if (nameEl) {
    nameEl.replaceChildren();
    nameEl.appendChild(document.createTextNode(t('admin.customizing_item')));
    const strong = document.createElement('strong');
    strong.textContent = currentModalItemName || '—';
    nameEl.appendChild(strong);
  }

  body.replaceChildren();

  if (draftOptions.length === 0) {
    const empty = el('div', { className: 'options-empty' });
    empty.appendChild(makeIcon('settings', 'icon-xl'));
    empty.appendChild(el('p', { text: 'No options yet. Add a group to get started.', style: 'margin: 0;' }));
    body.appendChild(empty);
  } else {
    draftOptions.forEach((group, gi) => {
      body.appendChild(renderGroupRow(group, gi));
    });
  }

  const addGroupBtn = el('button', {
    className: 'option-add-group',
    onclick: () => {
      draftOptions.push({
        name: '',
        is_required: false,
        is_single_choice: true,
        choices: [{ name: '', is_default: true }],
      });
      renderOptionsModal();
    },
  }, [makeIcon('plus'), document.createTextNode(t('admin.btn_add_group'))]);
  body.appendChild(addGroupBtn);
}

function renderGroupRow(group, gi) {
  const nameInput = el('input', {
    type: 'text',
    className: 'input option-group-name',
    value: group.name,
    placeholder: 'Group name (e.g. Spice Level)',
  });
  nameInput.addEventListener('input', (e) => { draftOptions[gi].name = e.target.value; });

  const removeGroupBtn = el('button', {
    className: 'option-group-remove',
    title: 'Remove group',
    onclick: () => {
      if (!confirm(t('admin.group_remove_confirm', { name: group.name || 'unnamed' }))) return;
      draftOptions.splice(gi, 1);
      renderOptionsModal();
    },
  }, [makeIcon('trash')]);

  const requiredCheck = el('input', { type: 'checkbox', checked: group.is_required });
  requiredCheck.addEventListener('change', (e) => {
    draftOptions[gi].is_required = e.target.checked;
  });

  const singleCheck = el('input', { type: 'checkbox', checked: group.is_single_choice });
  singleCheck.addEventListener('change', (e) => {
    draftOptions[gi].is_single_choice = e.target.checked;
    if (e.target.checked) {
      let seen = false;
      for (const c of draftOptions[gi].choices) {
        if (c.is_default) {
          if (seen) c.is_default = false;
          else seen = true;
        }
      }
    }
    renderOptionsModal();
  });

  const flags = el('div', { className: 'option-group-flags' }, [
    el('label', {}, [requiredCheck, document.createTextNode(t('admin.option_required'))]),
    el('label', {}, [singleCheck, document.createTextNode(t('admin.option_single_choice'))]),
  ]);

  const choicesContainer = el('div', { className: 'option-choices' });
  group.choices.forEach((choice, ci) => {
    choicesContainer.appendChild(renderChoiceRow(group, gi, choice, ci));
  });

  const addChoiceBtn = el('button', {
    className: 'option-add-choice',
    onclick: () => {
      draftOptions[gi].choices.push({ name: '', is_default: false });
      renderOptionsModal();
    },
  }, [makeIcon('plus'), document.createTextNode(t('admin.btn_add_choice'))]);

  return el('div', { className: 'option-group-card' }, [
    el('div', { className: 'option-group-head' }, [nameInput, removeGroupBtn]),
    flags,
    choicesContainer,
    addChoiceBtn,
  ]);
}

function renderChoiceRow(group, gi, choice, ci) {
  const nameInput = el('input', {
    type: 'text',
    className: 'option-choice-name',
    value: choice.name,
    placeholder: 'Choice name',
  });
  nameInput.addEventListener('input', (e) => {
    draftOptions[gi].choices[ci].name = e.target.value;
  });

  const isSingle = group.is_single_choice;
  const defaultInput = el('input', {
    type: isSingle ? 'radio' : 'checkbox',
    name: isSingle ? `group-${gi}-default` : undefined,
    checked: choice.is_default,
  });
  defaultInput.addEventListener('change', (e) => {
    if (isSingle) {
      draftOptions[gi].choices.forEach((c, i) => { c.is_default = (i === ci); });
    } else {
      draftOptions[gi].choices[ci].is_default = e.target.checked;
    }
  });

  const removeBtn = el('button', {
    className: 'option-choice-remove',
    title: 'Remove choice',
    onclick: () => {
      draftOptions[gi].choices.splice(ci, 1);
      renderOptionsModal();
    },
  }, [makeIcon('close', 'icon-sm')]);

  return el('div', { className: 'option-choice-row' }, [
    nameInput,
    el('label', { className: 'option-choice-default' }, [
      defaultInput,
      document.createTextNode(t('admin.option_default')),
    ]),
    removeBtn,
  ]);
}

async function saveOptionsModal() {
  // Validate
  for (const group of draftOptions) {
    if (!group.name.trim()) { toast('Every group needs a name', 'warn'); return; }
    if (group.choices.length === 0) {
      toast(`Group "${group.name}" needs at least one choice`, 'warn');
      return;
    }
    for (const c of group.choices) {
      if (!c.name.trim()) {
        toast(`Group "${group.name}" has an empty choice`, 'warn');
        return;
      }
    }
    if (group.is_required && group.is_single_choice) {
      const defaults = group.choices.filter((c) => c.is_default).length;
      if (defaults !== 1) {
        toast(`Group "${group.name}": required single-choice needs exactly one default`, 'warn');
        return;
      }
    }
    if (group.is_single_choice && group.choices.filter((c) => c.is_default).length > 1) {
      toast(`Group "${group.name}": only one choice can be default`, 'warn');
      return;
    }
  }

  try {
    await api(`/api/admin/menu-items/${currentModalItemId}/options`, {
      method: 'PUT',
      body: JSON.stringify({
        groups: draftOptions.map((g) => ({
          name: g.name.trim(),
          is_required: g.is_required,
          is_single_choice: g.is_single_choice,
          choices: g.choices.map((c) => ({
            name: c.name.trim(),
            is_default: c.is_default,
          })),
        })),
      }),
    });
    toast('Options saved', 'success');
    closeOptionsModal();
    await refreshMenuItems();
  } catch (e) {
    if (e.message === 'unauthorized') return;
    toast(e.message, 'error');
  }
}

// Modal event wiring (idempotent — safe if script loads twice)
$('options-save')?.addEventListener('click', saveOptionsModal);
$('options-cancel')?.addEventListener('click', closeOptionsModal);
$('options-modal')?.addEventListener('click', (e) => {
  if (e.target.id === 'options-modal') closeOptionsModal();
});

// ---------- A3: SVG helper for JS-rendered buttons ----------

function makeIcon(name, sizeClass = 'icon-sm') {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', `icon ${sizeClass}`);
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `/shared/icons.svg#${name}`);
  svg.appendChild(use);
  return svg;
}

// Wire live-refresh button (added in A4)
$('live-refresh')?.addEventListener('click', () => refreshLive());

// ---------- A4: kitchen URL wiring ----------
// (Standalone block — runs at script load, wires the kitchen card.
//  Safe to run even if elements are already set.)

(function wireKitchenUrl() {
  const kUrlEl = document.getElementById('kitchen-url');
  const kCopy   = document.getElementById('copy-kitchen-url');
  const kOpen   = document.getElementById('open-kitchen-url');

  if (!kUrlEl && !kCopy && !kOpen) return; // not on this page

  // Build the URL from current origin. Fall back to window.location.hostname
  // in case origin is somehow blank (older browsers / odd contexts).
  const origin = window.location.origin || `${window.location.protocol}//${window.location.host}`;
  const kitchenUrl = `${origin}/kitchen/`;

  if (kUrlEl) {
    kUrlEl.textContent = kitchenUrl;
    kUrlEl.title = kitchenUrl;
  }

  if (kOpen) {
    kOpen.href = kitchenUrl;
  }

  if (kCopy) {
    kCopy.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(kitchenUrl);
        if (typeof toast === 'function') {
          toast('Kitchen URL copied', 'success');
        } else {
          kCopy.textContent = t('admin.btn_copied');
          setTimeout(() => { kCopy.textContent = 'Copy'; }, 1500);
        }
      } catch (err) {
        // Clipboard API fails on insecure contexts (http://) in some browsers.
        // Fall back to a hidden textarea + execCommand.
        try {
          const ta = document.createElement('textarea');
          ta.value = kitchenUrl;
          ta.style.position = 'fixed';
          ta.style.left = '-9999px';
          document.body.appendChild(ta);
          ta.select();
          document.execCommand('copy');
          ta.remove();
          if (typeof toast === 'function') {
            toast('Kitchen URL copied', 'success');
          }
        } catch (fallbackErr) {
          console.warn('[kitchen-url] copy failed:', err, fallbackErr);
          if (typeof toast === 'function') {
            toast('Copy failed — select and copy manually', 'error');
          }
        }
      }
    });
  }
})();


(function wireAdminReportsTab() {
  document.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-tab="reports"]');
    if (!btn) return;
    const frame = document.getElementById('admin-reports-frame');
    if (frame && frame.dataset.src && frame.getAttribute('src') === 'about:blank') {
      frame.setAttribute('src', frame.dataset.src);
    }
  });
})();


(function wireReportsPanelActivation() {
  function activateReportsPanel() {
    document.querySelectorAll('.tab').forEach((t) => {
      t.classList.toggle('active', t.dataset.tab === 'reports');
    });
    document.querySelectorAll('.panel').forEach((panel) => {
      const isTarget = panel.dataset.panel === 'reports';
      panel.classList.toggle('active', isTarget);
      if (isTarget) panel.style.display = '';
    });
    const titleEl = document.getElementById('page-title');
    if (titleEl && typeof t === 'function') {
      titleEl.textContent = t('reports.nav_link');
    }
    const frame = document.getElementById('admin-reports-frame');
    if (frame && frame.dataset.src && frame.getAttribute('src') === 'about:blank') {
      frame.setAttribute('src', frame.dataset.src);
    }
  }

  document.addEventListener('click', (ev) => {
    const btn = ev.target.closest('.tab[data-tab="reports"]');
    if (!btn) return;
    activateReportsPanel();
  });

  document.addEventListener('keydown', (ev) => {
    if (ev.target && /INPUT|TEXTAREA|SELECT/.test(ev.target.tagName)) return;
    if (ev.key === '8' && !ev.metaKey && !ev.ctrlKey && !ev.altKey) {
      activateReportsPanel();
    }
  });
})();


(function syncReportTabLabel() {
  function refreshReportLabel() {
    document.querySelectorAll('[data-i18n="reports.nav_link"]').forEach((el) => {
      if (typeof t === 'function') {
        const val = t('reports.nav_link');
        if (val && val !== 'reports.nav_link') el.textContent = val;
      }
    });
  }
  window.addEventListener('DOMContentLoaded', () => setTimeout(refreshReportLabel, 120));
  document.addEventListener('change', (ev) => {
    if (ev.target && ev.target.matches('select[data-lang], #lang-select, [id*="lang"]')) {
      setTimeout(refreshReportLabel, 120);
    }
  });
})();


(function wireTableServiceAlerts() {
  function showServiceToast(msg) {
    let box = document.getElementById('admin-service-toast');
    if (!box) {
      box = document.createElement('div');
      box.id = 'admin-service-toast';
      box.style.cssText = 'position:fixed;right:18px;bottom:18px;z-index:9999;display:flex;flex-direction:column;gap:8px;max-width:340px;';
      document.body.appendChild(box);
    }
    const item = document.createElement('div');
    item.style.cssText = 'background:#052c65;color:#fff;padding:10px 14px;border-radius:10px;box-shadow:0 8px 20px rgba(5,44,101,0.25);font-size:13px;font-weight:600;';
    item.textContent = msg;
    box.appendChild(item);
    setTimeout(() => item.remove(), 6000);
  }

  function attachSocketListener() {
    const sock = window.socket || window.adminSocket;
    if (!sock || typeof sock.on !== 'function' || sock._hasServiceReqHook) return;
    sock._hasServiceReqHook = true;
    sock.on('table:service_request', (payload) => {
      const tLabel = payload?.tableNumber ? `Table ${payload.tableNumber}` : `Table #${payload?.tableId || ''}`;
      const text = payload?.type === 'request_bill'
        ? `${tLabel} requested bill (Counter Pay)`
        : `${tLabel} called waiter`;
      showServiceToast(text);
      if (typeof refresh === 'function') refresh();
    });
  }

  setInterval(attachSocketListener, 800);
})();
