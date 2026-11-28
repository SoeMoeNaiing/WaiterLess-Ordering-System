import { initI18n, t, getLang, setLang, applyTranslations } from '/i18n/i18n.js';

const $ = (id) => document.getElementById(id);

let currencySymbol = '';
let restaurantName = '';

function getToken() {
  const m = window.location.pathname.match(/^\/t\/([^/?#]+)/);
  return m ? m[1] : null;
}

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'text') node.textContent = v;
    else if (k === 'className') node.className = v;
    else if (k === 'onerror') node.onerror = v;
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

async function loadPublicSettings() {
  try {
    const s = await fetch('/api/public/settings').then((r) => r.json());
    currencySymbol = s.currency || '';
    restaurantName = s.restaurant_name || '';
    if (restaurantName) {
      document.title = restaurantName;
      const h = $('restaurant');
      if (h) h.textContent = restaurantName;
    }
  } catch (e) {
    console.warn('[settings] load failed', e);
  }
}

// ---------- State ----------

let currentMenu = null;
let lastMenuData = null;
let menuByItemId = new Map();
let selectedCategoryKey = 'all';
let cart = [];

// Cart entry: { itemId, qty, selections: [{group_id, choice_id}], notes, signature }
// signature is a stable string so identical configurations merge

function makeSignature(itemId, selections, notes) {
  const sels = [...(selections || [])].sort((a, b) =>
    a.group_id - b.group_id || a.choice_id - b.choice_id
  );
  const selSig = sels.map((s) => `${s.group_id}:${s.choice_id}`).join(',');
  const notesSig = (notes || '').trim();
  return `${itemId}|${selSig}|${notesSig}`;
}

// ---------- Cart ----------

function cartKey(token) { return `cart:${token}`; }

function loadCart(token) {
  try {
    const raw = localStorage.getItem(cartKey(token));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((e) => e && Number.isInteger(e.itemId) && e.qty > 0).map((e) => ({
      itemId: e.itemId,
      qty: e.qty,
      selections: Array.isArray(e.selections) ? e.selections : [],
      notes: typeof e.notes === 'string' ? e.notes : '',
      signature: e.signature || makeSignature(e.itemId, e.selections, e.notes),
    }));
  } catch {
    return [];
  }
}

function saveCart(token) {
  localStorage.setItem(cartKey(token), JSON.stringify(cart));
}

function addToCart(itemId, selections, notes) {
  const signature = makeSignature(itemId, selections, notes);
  const existing = cart.find((e) => e.signature === signature);
  if (existing) existing.qty += 1;
  else cart.push({ itemId, qty: 1, selections: selections || [], notes: notes || '', signature });
  saveCart(getToken());
  renderMenu();
  renderCartBar();
  renderCartPanel();
  showCartToast();
}

function setQty(signature, qty) {
  if (qty <= 0) cart = cart.filter((e) => e.signature !== signature);
  else {
    const e = cart.find((x) => x.signature === signature);
    if (e) e.qty = qty;
  }
  saveCart(getToken());
  renderMenu();
  renderCartBar();
  renderCartPanel();
}

function cartCount() {
  return cart.reduce((s, e) => s + e.qty, 0);
}

function cartTotal() {
  let total = 0;
  for (const e of cart) {
    const item = menuByItemId.get(e.itemId);
    if (item) total += item.price * e.qty;
  }
  return total;
}

function normalizeCartEntries(entries) {
  const merged = new Map();
  for (const entry of entries) {
    const nextSig = makeSignature(entry.itemId, entry.selections, entry.notes);
    const normalized = { ...entry, signature: nextSig };
    const existing = merged.get(nextSig);
    if (existing) {
      existing.qty += normalized.qty;
    } else {
      merged.set(nextSig, normalized);
    }
  }
  return Array.from(merged.values());
}

function pruneStaleSelections(item, selections) {
  if (!item || !Array.isArray(item.option_groups) || !Array.isArray(selections)) return [];
  const validByGroup = new Map();
  for (const g of item.option_groups) {
    const choiceIds = new Set((g.choices || []).map((c) => c.id));
    validByGroup.set(g.id, choiceIds);
  }
  return selections.filter((sel) => {
    if (!sel || !validByGroup.has(sel.group_id)) return false;
    return validByGroup.get(sel.group_id).has(sel.choice_id);
  });
}

function selectionsToNames(item, selections) {
  // Convert [{group_id, choice_id}] to [{group, choice}] using item.option_groups
  const groups = item.option_groups || [];
  const out = [];
  for (const sel of selections || []) {
    const g = groups.find((x) => x.id === sel.group_id);
    if (!g) continue;
    const c = g.choices.find((x) => x.id === sel.choice_id);
    if (!c) continue;
    out.push({ group: g.name, choice: c.name });
  }
  return out;
}

// ---------- Cart bar ----------

function renderCartBar() {
  const bar = $('cart-bar');
  const count = cartCount();
  if (count === 0) {
    bar.classList.remove('show');
    return;
  }
  $('cart-count').textContent = String(count);
  $('cart-total').textContent = formatPrice(cartTotal());
  bar.classList.add('show');
}

function isPaymentStepActive() {
  return $('cart-inner')?.dataset?.mode === 'payment';
}

function syncPlaceOrderVisibility() {
  const po = $('place-order');
  if (!po) return;
  if (isPaymentStepActive()) {
    po.style.display = 'none';
  } else {
    po.style.display = '';
    po.textContent = t('customer.place_order');
  }
}

function resetCartModalState() {
  const inner = $('cart-inner');
  if (inner && inner.dataset.mode === 'payment') {
    delete inner.dataset.mode;
  }
  if ($('cart-title')) $('cart-title').textContent = t('customer.your_cart');
  if ($('cart-close')) {
    $('cart-close').style.display = '';
  }
  syncPlaceOrderVisibility();
}

function renderCartPanel() {
  if ($('cart-inner').dataset.mode === 'confirmation') return;
  resetCartModalState();

  const root = $('cart-items');
  root.replaceChildren();

  if (cart.length === 0) {
    root.appendChild(el('div', {
      className: 'muted',
      text: t('customer.cart_empty'),
      style: 'padding: 1rem 0; color:#888;',
    }));
    $('place-order').disabled = true;
    return;
  }

  $('place-order').disabled = false;

  for (const entry of cart) {
    const item = menuByItemId.get(entry.itemId);
    if (!item) continue;

    const dec = el('button', { text: '\u2212', onclick: () => setQty(entry.signature, entry.qty - 1) });
    const inc = el('button', { text: '+', onclick: () => setQty(entry.signature, entry.qty + 1) });
    const qty = el('span', { text: String(entry.qty), style: 'min-width: 1.5rem; text-align:center;' });

    const cleanSelections = pruneStaleSelections(item, entry.selections);
  if (cleanSelections.length !== (entry.selections || []).length) {
    entry.selections = cleanSelections;
    entry.signature = makeSignature(entry.itemId, entry.selections, entry.notes);
  }
  const options = selectionsToNames(item, entry.selections);
    const optionsRow = options.length > 0
      ? el('div', { className: 'cart-line-options' },
          options.map((o) => el('span', { className: 'cart-line-option', text: o.choice }))
        )
      : null;

    const notesRow = entry.notes
      ? el('div', { style: 'font-size:0.75rem;color:#b02a37;margin-top:0.2rem;', text: `“${entry.notes}”` })
      : null;

    const nameBlock = el('div', { className: 'name' }, [
      el('span', { text: `${item.name} — ${formatPrice(item.price)}` }),
      optionsRow,
      notesRow,
    ]);

    root.appendChild(el('div', { className: 'cart-row' }, [
      nameBlock,
      el('span', { className: 'qty-controls' }, [dec, qty, inc]),
    ]));
  }
}

// ---------- Menu rendering ----------

function categoryKey(cat) {
  return cat.id === null || cat.id === undefined ? '__other__' : String(cat.id);
}

function renderFilteredItems(listEl) {
  listEl.replaceChildren();

  const visibleCats = selectedCategoryKey === 'all'
    ? currentMenu
    : currentMenu.filter((cat) => categoryKey(cat) === selectedCategoryKey);

  if (visibleCats.length === 0) {
    listEl.appendChild(el('div', { className: 'empty', text: t('customer.empty_menu') }));
    return;
  }

  for (const cat of visibleCats) {
    const catName = cat.id === null || cat.id === undefined ? t('customer.other') : cat.name;
    listEl.appendChild(el('h2', { text: catName }));
    const items = Array.isArray(cat.items) ? cat.items : [];
    if (items.length === 0) {
      listEl.appendChild(el('div', { className: 'empty', text: t('customer.empty_menu') }));
      continue;
    }
    for (const item of items) {
      listEl.appendChild(renderMenuItem(item));
    }
  }
}

function renderMenu() {
  const root = $('root');

  if (!currentMenu || currentMenu.length === 0) {
    root.replaceChildren();
    root.appendChild(el('div', { className: 'empty', text: t('customer.empty_menu') }));
    return;
  }

  const validKeys = new Set(['all', ...currentMenu.map(categoryKey)]);
  if (!validKeys.has(selectedCategoryKey)) {
    selectedCategoryKey = 'all';
  }

  let bar = root.querySelector('.cat-bar');
  let listEl = $('cat-items-list');

  if (!bar || !listEl) {
    root.replaceChildren();
    bar = el('div', { className: 'cat-bar', role: 'tablist', 'aria-label': 'Categories' });
    listEl = el('div', { id: 'cat-items-list' });
    root.appendChild(bar);
    root.appendChild(listEl);
  }

  const totalItems = currentMenu.reduce(
    (sum, cat) => sum + (Array.isArray(cat.items) ? cat.items.length : 0),
    0
  );
  const allLabel = t('customer.all_categories') !== 'customer.all_categories'
    ? t('customer.all_categories')
    : 'All';

  const entries = [
    { key: 'all', label: allLabel, count: totalItems },
    ...currentMenu.map((cat) => ({
      key: categoryKey(cat),
      label: cat.id === null || cat.id === undefined ? t('customer.other') : cat.name,
      count: Array.isArray(cat.items) ? cat.items.length : 0,
    })),
  ];

  bar.replaceChildren();
  for (const entry of entries) {
    const isActive = selectedCategoryKey === entry.key;
    const btn = el('button', {
      type: 'button',
      className: `cat-btn${isActive ? ' active' : ''}`,
      'aria-selected': isActive ? 'true' : 'false',
      onclick: () => {
        if (selectedCategoryKey === entry.key) return;
        selectedCategoryKey = entry.key;
        bar.querySelectorAll('.cat-btn').forEach((node) => {
          const matched = node.dataset.catKey === selectedCategoryKey;
          node.classList.toggle('active', matched);
          node.setAttribute('aria-selected', matched ? 'true' : 'false');
        });
        renderFilteredItems(listEl);
        btn.scrollIntoView({ behavior: 'auto', inline: 'center', block: 'nearest' });
        window.scrollTo({ top: 0, behavior: 'auto' });
      },
    }, [
      document.createTextNode(entry.label),
      el('span', { className: 'cat-count', text: String(entry.count) }),
    ]);
    btn.dataset.catKey = entry.key;
    bar.appendChild(btn);
  }

  renderFilteredItems(listEl);
}

function renderMenuItem(item) {
  const soldOut = item.is_available === 0;
  const hasOptions = Array.isArray(item.option_groups) && item.option_groups.length > 0;

  const img = el('img', {
    src: item.image_path || '/admin/placeholder.svg',
    alt: item.name,
    onerror: (e) => { e.target.src = '/admin/placeholder.svg'; },
  });

  const price = el('span', { className: 'price', text: formatPrice(item.price) });
  if (soldOut) price.appendChild(el('span', { className: 'sold', text: t('customer.sold_out') }));

  const nameRow = el('div', { className: 'name' }, [
    item.name,
    hasOptions ? el('span', { className: 'customize-badge', text: '\u2699 Customize' }) : null,
  ]);

  // How many of this item (any signature) are in cart?
  const inCartQty = cart.filter((e) => e.itemId === item.id).reduce((s, e) => s + e.qty, 0);
  if (inCartQty > 0) {
    nameRow.appendChild(el('span', { className: 'qty-badge', text: `\u00d7${inCartQty}` }));
  }

  const info = el('div', { className: 'info' }, [
    nameRow,
    item.description ? el('div', { className: 'desc', text: item.description }) : null,
    price,
  ]);

  const div = el('div', { className: `item${soldOut ? ' sold-out' : ''}` }, [img, info]);
  if (!soldOut) {
    div.onclick = () => {
      if (hasOptions) openPicker(item);
      else addToCart(item.id, [], '');
    };
  }
  return div;
}

// ---------- Picker sheet ----------

let currentPickerItem = null;
let currentPickerState = {};
const pickerDraftsByItemId = new Map();

function buildDefaultPickerState(item) {
  const state = { selections: {}, notes: '' };
  for (const g of item.option_groups || []) {
    const def = g.choices.find((c) => c.is_default === 1);
    state.selections[g.id] = def ? [def.id] : [];
  }
  return state;
}

function clonePickerState(state) {
  const selections = {};
  for (const [k, v] of Object.entries(state?.selections || {})) {
    selections[k] = Array.isArray(v) ? [...v] : [];
  }
  return {
    selections,
    notes: typeof state?.notes === 'string' ? state.notes : '',
  };
}

function saveCurrentPickerDraft() {
  if (!currentPickerItem) return;
  pickerDraftsByItemId.set(currentPickerItem.id, clonePickerState(currentPickerState));
}

function openPicker(item) {
  saveCurrentPickerDraft();
  currentPickerItem = item;
  const saved = pickerDraftsByItemId.get(item.id);
  currentPickerState = saved ? clonePickerState(saved) : buildDefaultPickerState(item);

  renderPickerSheet();
  $('picker-overlay').classList.add('show');
}

function closePicker() {
  saveCurrentPickerDraft();
  $('picker-overlay').classList.remove('show');
  currentPickerItem = null;
  currentPickerState = {};
}

function pickerIsValid() {
  if (!currentPickerItem) return false;
  for (const g of currentPickerItem.option_groups) {
    if (g.is_required) {
      const picked = currentPickerState.selections[g.id] || [];
      if (picked.length === 0) return false;
    }
  }
  return true;
}

function renderPickerSheet() {
  const item = currentPickerItem;
  if (!item) return;

  const sheet = $('picker-sheet');
  sheet.replaceChildren();

  const head = el('div', { className: 'picker-head' }, [
    el('h3', { text: item.name }),
    el('button', { className: 'picker-close', text: '\u00d7', onclick: closePicker }),
  ]);

  const body = el('div', { className: 'picker-body' });

  for (const g of item.option_groups) {
    const picked = currentPickerState.selections[g.id] || [];
    const hintText = g.is_required
      ? (g.is_single_choice ? 'Required — pick one' : 'Required')
      : (g.is_single_choice ? 'Optional — pick one' : 'Optional');

    const groupEl = el('div', { className: 'picker-group' }, [
      el('div', { className: 'picker-group-head' }, [
        el('span', { className: 'picker-group-name', text: g.name }),
        el('span', {
          className: `picker-group-hint${g.is_required ? ' required' : ''}`,
          text: hintText,
        }),
      ]),
    ]);

    for (const c of g.choices) {
      const isSelected = picked.includes(c.id);
      const input = el('input', {
        type: g.is_single_choice ? 'radio' : 'checkbox',
        name: g.is_single_choice ? `group-${g.id}` : undefined,
        checked: isSelected,
      });

      input.addEventListener('change', () => {
        if (g.is_single_choice) {
          currentPickerState.selections[g.id] = [c.id];
        } else {
          const list = currentPickerState.selections[g.id] || [];
          const idx = list.indexOf(c.id);
          if (idx >= 0) list.splice(idx, 1);
          else list.push(c.id);
          currentPickerState.selections[g.id] = list;
        }
        renderPickerSheet();
      });

      const row = el('label', {
        className: `picker-choice${isSelected ? ' selected' : ''}`,
      }, [
        input,
        el('span', { text: c.name }),
      ]);
      groupEl.appendChild(row);
    }

    body.appendChild(groupEl);
  }

  // Notes field
  const notesGroup = el('div', { className: 'picker-group' }, [
    el('label', { className: 'picker-notes-label', text: 'Special request (optional)' }),
    (() => {
      const ta = el('textarea', {
        className: 'picker-notes',
        maxLength: 200,
        placeholder: t('customer.note_placeholder'),
      });
      ta.value = currentPickerState.notes || '';
      ta.addEventListener('input', (e) => {
        currentPickerState.notes = e.target.value;
      });
      return ta;
    })(),
  ]);
  body.appendChild(notesGroup);

  const valid = pickerIsValid();
  const foot = el('div', { className: 'picker-foot' }, [
    el('button', {
      className: 'picker-add',
      disabled: !valid,
      text: valid
        ? `Add to cart — ${formatPrice(item.price)}`
        : 'Fill required options',
      onclick: () => {
        if (!pickerIsValid()) return;
        const selections = [];
        for (const g of item.option_groups) {
          for (const cid of currentPickerState.selections[g.id] || []) {
            selections.push({ group_id: g.id, choice_id: cid });
          }
        }
        addToCart(item.id, selections, currentPickerState.notes.trim());
        pickerDraftsByItemId.delete(item.id);
        closePicker();
      },
    }),
    el('div', { className: 'picker-hint' }),
  ]);

  sheet.appendChild(head);
  sheet.appendChild(body);
  sheet.appendChild(foot);
}

// ---------- Toast ----------

let cartToastTimer = null;
function showCartToast() {
  let tEl = $('cart-toast');
  if (!tEl) {
    tEl = document.createElement('div');
    tEl.id = 'cart-toast';
    tEl.className = 'cart-toast';
    document.body.appendChild(tEl);
  }
  tEl.textContent = `\u2713 ${t('customer.view_cart')} (${cartCount()})`;
  tEl.classList.add('show');
  clearTimeout(cartToastTimer);
  cartToastTimer = setTimeout(() => tEl.classList.remove('show'), 1400);
}

function createPaymentIcon(id) {
  const wrap = document.createElement('div');
  wrap.className = 'demo-pay-icon';
  const svgs = {
    mmqr: '<svg viewBox="0 0 36 36" width="36" height="36"><rect width="36" height="36" rx="8" fill="#0F172A"/><rect x="6" y="6" width="9" height="9" rx="1.5" fill="none" stroke="#38BDF8" stroke-width="2"/><rect x="8.5" y="8.5" width="4" height="4" fill="#38BDF8"/><rect x="21" y="6" width="9" height="9" rx="1.5" fill="none" stroke="#FACC15" stroke-width="2"/><rect x="23.5" y="8.5" width="4" height="4" fill="#FACC15"/><rect x="6" y="21" width="9" height="9" rx="1.5" fill="none" stroke="#F43F5E" stroke-width="2"/><rect x="8.5" y="23.5" width="4" height="4" fill="#F43F5E"/><text x="25.5" y="27" text-anchor="middle" fill="#FFFFFF" font-size="7" font-weight="800" font-family="sans-serif">MMQR</text></svg>',
    kpay: '<svg viewBox="0 0 36 36" width="36" height="36"><rect width="36" height="36" rx="8" fill="#0054A6"/><circle cx="18" cy="18" r="11" fill="#FFFFFF" fill-opacity="0.14"/><text x="18" y="22" text-anchor="middle" fill="#FFFFFF" font-size="11" font-weight="800" font-family="sans-serif">KPay</text></svg>',
    wavepay: '<svg viewBox="0 0 36 36" width="36" height="36"><rect width="36" height="36" rx="8" fill="#FACC15"/><path d="M6 21c3-4 6-4 9 0s6 4 9 0 4-3 6-1" fill="none" stroke="#0284C7" stroke-width="2.6" stroke-linecap="round"/><text x="18" y="14" text-anchor="middle" fill="#0F172A" font-size="8.5" font-weight="800" font-family="sans-serif">WAVE</text></svg>',
    ayapay: '<svg viewBox="0 0 36 36" width="36" height="36"><rect width="36" height="36" rx="8" fill="#B91C1C"/><text x="18" y="21.5" text-anchor="middle" fill="#FFFFFF" font-size="10.5" font-weight="800" font-family="sans-serif">AYA</text></svg>',
    counter: '<svg viewBox="0 0 36 36" width="36" height="36"><rect width="36" height="36" rx="8" fill="#15803D"/><rect x="7" y="11" width="22" height="14" rx="2.5" fill="none" stroke="#FFFFFF" stroke-width="2"/><circle cx="18" cy="18" r="3" fill="#FFFFFF"/></svg>',
  };
  wrap.innerHTML = svgs[id] || svgs.mmqr;
  return wrap;
}

function showDemoPaymentStep(token, order, onPaid) {
  const inner = $('cart-inner');
  inner.dataset.mode = 'payment';

  const methods = [
    { id: 'mmqr', name: 'MMQR Scan & Pay', desc: 'Instant Myanmar National QR interoperable payment' },
    { id: 'kpay', name: 'KBZPay', desc: t('customer.pay_kpay_desc') },
    { id: 'wavepay', name: 'Wave Pay', desc: t('customer.pay_wavepay_desc') },
    { id: 'ayapay', name: 'AYA Pay', desc: 'Pay with AYA Pay mobile wallet' },
    { id: 'counter', name: 'Counter Pay', desc: 'Pay cashier at counter (notifies staff immediately)' },
  ];
  let selectedMethod = 'mmqr';
  let isSubmitting = false;

  $('cart-title').textContent = t('customer.payment_checkout_title').replace('{id}', String(order.id));

  const itemsBox = $('cart-items');
  const err = $('cart-error');
  err.style.display = 'none';
  err.textContent = '';

  $('place-order').style.display = 'none';
  $('cart-close').style.display = '';

  function renderSelectorView(errorMsg) {
    itemsBox.replaceChildren();
    if (errorMsg) {
      err.textContent = errorMsg;
      err.style.display = 'block';
    } else {
      err.style.display = 'none';
      err.textContent = '';
    }

    const methodButtons = methods.map((m) => {
      const b = el('button', {
        type: 'button',
        className: `demo-pay-method${m.id === selectedMethod ? ' selected' : ''}`,
        disabled: isSubmitting,
        onclick: () => {
          if (isSubmitting) return;
          selectedMethod = m.id;
          for (const btnEl of methodButtons) btnEl.classList.remove('selected');
          b.classList.add('selected');
        },
      }, [
        createPaymentIcon(m.id),
        el('div', { className: 'demo-pay-meta' }, [
          el('span', { className: 'demo-pay-name', text: m.name }),
          el('span', { className: 'demo-pay-desc', text: m.desc }),
        ]),
        el('span', { className: 'demo-pay-radio' }),
      ]);
      return b;
    });

    const confirmBtn = el('button', {
      type: 'button',
      className: 'demo-pay-confirm',
      disabled: isSubmitting,
      text: isSubmitting ? 'Processing…' : `Confirm & Pay ${formatPrice(order.total)}`,
      onclick: async () => {
        if (isSubmitting) return;
        isSubmitting = true;
        err.style.display = 'none';
        err.textContent = '';

        const chosen = methods.find((x) => x.id === selectedMethod) || methods[0];
        const stageTitle = el('div', { className: 'demo-stage-title', text: `Connecting to ${chosen.name}…` });
        const stageSub = el('div', { className: 'demo-stage-sub', text: 'Authorizing simulated transaction' });
        const indicator = el('div', { className: 'demo-spinner' });

        itemsBox.replaceChildren(el('div', { className: 'demo-pay-stage' }, [
          indicator,
          stageTitle,
          stageSub,
        ]));

        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        try {
          await wait(550);
          stageTitle.textContent = selectedMethod === 'counter'
            ? t('customer.notifying_counter')
            : t('customer.verifying_payment').replace('{method}', chosen.name);
          stageSub.textContent = `Order #${order.id} • ${formatPrice(order.total)}`;

          const payRes = await fetch(`/api/customer/orders/${order.id}/pay`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ token, method: selectedMethod }),
          });
          const payBody = await payRes.json().catch(() => ({}));
          if (!payRes.ok) throw new Error(payBody.error || `HTTP ${payRes.status}`);

          await wait(450);
          indicator.className = 'demo-check';
          indicator.textContent = '✓';
          stageTitle.textContent = selectedMethod === 'counter'
            ? t('customer.counter_notified')
            : t('customer.payment_confirmed');
          stageSub.textContent = t('customer.paid_via_ref').replace('{method}', chosen.name).replace('{ref}', payBody.order?.payment_ref || '');

          if (typeof onPaid === 'function') onPaid();
          await wait(850);
          window.location.href = `/t/${token}/orders`;
        } catch (payErr) {
          isSubmitting = false;
          renderSelectorView(payErr.message || 'Demo payment failed');
        }
      },
    });

    itemsBox.appendChild(el('div', { className: 'demo-pay-box' }, [
      el('div', { className: 'demo-pay-header' }, [
        el('span', { className: 'demo-pay-badge', text: 'DEMO CHECKOUT' }),
        el('span', { className: 'demo-pay-desc', text: 'Select payment method' }),
      ]),
      el('div', { className: 'demo-pay-summary' }, [
        el('span', { className: 'lbl', text: `Total Payable (Order #${order.id})` }),
        el('span', { className: 'amt', text: formatPrice(order.total) }),
      ]),
      el('div', { className: 'demo-pay-methods' }, methodButtons),
      confirmBtn,
    ]));
  }

  renderSelectorView('');
  $('cart-panel').classList.add('show');
}

// ---------- Order submit ----------

async function placeOrder() {
  const btn = $('place-order');
  const err = $('cart-error');
  err.style.display = 'none';
  err.textContent = '';

  if (cart.length === 0) return;

  const token = getToken();
  const payload = {
    token,
    items: cart.map((e) => ({
      itemId: e.itemId,
      qty: e.qty,
      selections: e.selections,
      notes: e.notes || null,
    })),
  };

  btn.disabled = true;
  btn.textContent = t('customer.placing');

  let res = null;
  let body = {};
  try {
    res = await fetch('/api/customer/orders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);

    if (body.requires_payment && body.order) {
      showDemoPaymentStep(token, body.order, () => {
        cart = [];
        saveCart(token);
        renderMenu();
        renderCartBar();
        renderCartPanel();
      });
      return;
    }

    cart = [];
    saveCart(token);
    renderCartBar();
    window.location.href = `/t/${token}/orders`;
  } catch (e) {
    let message = body.error || e.message || t('customer.error_generic');
    if (res?.status === 429) {
      const secs = Math.max(1, Number(body.retry_after) || 1);
      message = t('customer.too_many_orders').replace('{seconds}', String(secs));
    }
    err.textContent = message;
    err.style.display = 'block';
    btn.disabled = false;
    btn.textContent = t('customer.place_order');
  }
}

// ---------- Boot ----------

async function boot() {
  const token = getToken();
  if (!token) {
    $('root').innerHTML = '';
    $('root').appendChild(el('div', { className: 'error', text: t('customer.error_url') }));
    return;
  }

  await initI18n();
  applyTranslations();
  await loadPublicSettings();

  const langSelect = $('lang-select');
  if (langSelect) {
    langSelect.value = getLang();
    langSelect.addEventListener('change', async (e) => {
      await setLang(e.target.value);
      if (lastMenuData) {
        $('table-label').textContent = `${t('customer.table')} ${lastMenuData.table.table_number}`;
      }
      renderMenu();
      renderCartPanel();
    });
  }

  cart = loadCart(token);

  try {
    const res = await fetch(`/api/customer/menu?token=${encodeURIComponent(token)}`);
    if (!res.ok) {
      let msg = t('customer.error_generic');
      if (res.status === 404) msg = t('customer.error_404');
      else if (res.status === 410) msg = t('customer.error_410');
      $('root').innerHTML = '';
      $('root').appendChild(el('div', { className: 'error', text: msg }));
      return;
    }

    const data = await res.json();
    lastMenuData = data;
    $('table-label').textContent = `${t('customer.table')} ${data.table.table_number}`;

    menuByItemId = new Map();
    for (const cat of data.categories) {
      for (const it of cat.items) menuByItemId.set(it.id, it);
    }

    cart = cart.filter((e) => menuByItemId.has(e.itemId));
    saveCart(token);

    currentMenu = data.categories;
    renderMenu();
    renderCartBar();
    renderCartPanel();
  } catch (e) {
    $('root').innerHTML = '';
    $('root').appendChild(el('div', {
      className: 'error',
      text: `${t('customer.error_network')}: ${e.message}`,
    }));
  }
}

// ---------- Wiring ----------

$('cart-bar').onclick = () => {
  syncPlaceOrderVisibility();
  $('cart-panel').classList.add('show');
};
$('cart-close').onclick = () => {
  resetCartModalState();
  $('cart-panel').classList.remove('show');
};
$('cart-panel').onclick = (e) => {
  if (e.target === $('cart-panel')) {
    resetCartModalState();
    $('cart-panel').classList.remove('show');
  }
};
$('place-order').onclick = placeOrder;
$('picker-overlay').onclick = (e) => {
  if (e.target.id === 'picker-overlay') closePicker();
};

boot();
