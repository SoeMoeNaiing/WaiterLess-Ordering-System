(function () {
  const params = new URLSearchParams(window.location.search);
  const isEmbedded = params.get('embedded') === '1' || window.self !== window.top;
  if (isEmbedded) {
    document.body.classList.add('is-embedded');
  }

  const state = {
    range: '7d',
    from: '',
    to: '',
    currencySymbol: 'Ks',
    data: null,
  };

  const $ = (id) => document.getElementById(id);
  const tooltip = $('chart-tooltip');

  function tr(key, fallback) {
    const fn = window.t || (window.i18n && window.i18n.t);
    if (typeof fn === 'function') {
      const out = fn(key);
      if (out && out !== key) return out;
    }
    return fallback;
  }

  function fmtNum(n) {
    return Number(n || 0).toLocaleString();
  }

  function animateValue(el, targetNum, formatter, duration = 420) {
    if (!el) return;
    const end = Number(targetNum || 0);
    const start = Number(el.dataset.numVal || 0);
    el.dataset.numVal = String(end);
    if (start === end || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      el.textContent = formatter(end);
      return;
    }
    const t0 = performance.now();
    function step(now) {
      const p = Math.min(1, (now - t0) / duration);
      const eased = 1 - Math.pow(1 - p, 3);
      el.textContent = formatter(start + (end - start) * eased);
      if (p < 1) requestAnimationFrame(step);
    }
    requestAnimationFrame(step);
  }

  function fmtMoney(n) {
    return `${fmtNum(Math.round(Number(n || 0)))} ${state.currencySymbol}`;
  }

  function showTip(ev, html) {
    tooltip.innerHTML = html;
    tooltip.style.display = 'block';
    tooltip.style.left = `${Math.min(ev.clientX + 12, window.innerWidth - 220)}px`;
    tooltip.style.top = `${Math.min(ev.clientY + 12, window.innerHeight - 90)}px`;
  }

  function hideTip() {
    tooltip.style.display = 'none';
  }

  function buildQueryString() {
    const qs = new URLSearchParams();
    qs.set('range', state.range);
    if (state.range === 'custom' && state.from && state.to) {
      qs.set('from', state.from);
      qs.set('to', state.to);
    }
    return qs.toString();
  }

  function renderTrendChart(series) {
    const wrap = $('trend-chart');
    if (!series || series.length === 0) {
      wrap.innerHTML = `<div class="empty-state">${tr('reports.no_data', 'No order activity in selected range')}</div>`;
      return;
    }

    const width = 680;
    const height = 240;
    const padL = 56;
    const padR = 18;
    const padT = 18;
    const padB = 34;
    const plotW = width - padL - padR;
    const plotH = height - padT - padB;

    const maxRev = Math.max(1, ...series.map((d) => Number(d.revenue || 0)));
    const count = series.length;
    const stepX = count > 1 ? plotW / (count - 1) : plotW / 2;

    const pts = series.map((d, idx) => {
      const x = count > 1 ? padL + idx * stepX : padL + plotW / 2;
      const rev = Number(d.revenue || 0);
      const y = padT + plotH - (rev / maxRev) * plotH;
      return { x, y, ...d };
    });

    const lineD = pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ');
    const areaD = `${lineD} L ${pts[pts.length - 1].x.toFixed(1)} ${(padT + plotH).toFixed(1)} L ${pts[0].x.toFixed(1)} ${(padT + plotH).toFixed(1)} Z`;

    let pathLen = 1200;
    for (let i = 1; i < pts.length; i++) {
      pathLen += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    }

    const gridLines = [0, 0.5, 1].map((frac) => {
      const y = padT + plotH - frac * plotH;
      const val = Math.round(maxRev * frac);
      return `
        <line x1="${padL}" y1="${y.toFixed(1)}" x2="${width - padR}" y2="${y.toFixed(1)}" stroke="#e5e7eb" stroke-dasharray="3 3" />
        <text x="${padL - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" font-size="10" fill="#6b7280">${fmtNum(val)}</text>
      `;
    }).join('');

    const xLabels = pts.map((p, idx) => {
      if (count > 10 && idx % Math.ceil(count / 7) !== 0 && idx !== count - 1) return '';
      return `<text x="${p.x.toFixed(1)}" y="${height - 8}" text-anchor="middle" font-size="10" fill="#6b7280">${p.bucket.slice(5)}</text>`;
    }).join('');

    wrap.innerHTML = `
      <svg viewBox="0 0 ${width} ${height}" width="100%" height="240" role="img" style="--stroke-len:${Math.ceil(pathLen + 40)};">
        <defs>
          <linearGradient id="revAreaGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#0a58ca" stop-opacity="0.22" />
            <stop offset="100%" stop-color="#0a58ca" stop-opacity="0.01" />
          </linearGradient>
        </defs>
        ${gridLines}
        <path class="trend-area-anim" d="${areaD}" fill="url(#revAreaGrad)" />
        <path class="trend-line-anim" d="${lineD}" fill="none" stroke="#0a58ca" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" />
        ${xLabels}
        ${pts.map((p, i) => `
          <circle class="trend-dot" data-idx="${i}" cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="4.5" fill="#0a58ca" stroke="#ffffff" stroke-width="1.5" />
        `).join('')}
      </svg>
    `;

    wrap.querySelectorAll('.trend-dot').forEach((el) => {
      const idx = Number(el.dataset.idx);
      const item = pts[idx];
      el.addEventListener('mousemove', (ev) => {
        showTip(ev, `<strong>${item.bucket}</strong><br/>${fmtMoney(item.revenue)}<br/>${fmtNum(item.orders_count)} ${tr('reports.col_orders', 'orders')}`);
      });
      el.addEventListener('mouseleave', hideTip);
    });
  }

  function renderPaymentBars(methods) {
    const box = $('payment-bars');
    if (!methods || methods.length === 0) {
      box.innerHTML = `<div class="empty-state">${tr('reports.no_data', 'No order activity in selected range')}</div>`;
      return;
    }

    const totalRev = Math.max(1, methods.reduce((s, m) => s + Number(m.revenue || 0), 0));
    const palette = ['', 'alt', 'warm'];

    box.innerHTML = methods.map((m, i) => {
      const rev = Number(m.revenue || 0);
      const pct = Math.min(100, Math.round((rev / totalRev) * 100));
      const label = String(m.method || 'other').toUpperCase();
      return `
        <div class="bar-row">
          <div class="bar-row-top">
            <span><strong>${label}</strong> (${fmtNum(m.orders_count)})</span>
            <span><strong>${fmtMoney(rev)}</strong> · ${pct}%</span>
          </div>
          <div class="bar-track">
            <div class="bar-fill ${palette[i % palette.length]}" style="width:${pct}%;"></div>
          </div>
        </div>
      `;
    }).join('');
  }

  function renderTopItems(items) {
    const box = $('top-items-box');
    if (!items || items.length === 0) {
      box.innerHTML = `<div class="empty-state">${tr('reports.no_data', 'No order activity in selected range')}</div>`;
      return;
    }
    const maxRev = Math.max(1, ...items.map((x) => Number(x.revenue || 0)));

    box.innerHTML = `
      <table class="report-table">
        <thead>
          <tr>
            <th>${tr('reports.col_item', 'Item')}</th>
            <th class="num">${tr('reports.col_qty', 'Qty')}</th>
            <th class="num">${tr('reports.col_revenue', 'Revenue')}</th>
          </tr>
        </thead>
        <tbody>
          ${items.map((x) => {
            const pct = Math.max(4, Math.round((Number(x.revenue || 0) / maxRev) * 100));
            return `
              <tr>
                <td>
                  <div>${x.name}</div>
                  <div class="bar-track" style="height:4px; margin-top:4px;"><div class="bar-fill" style="width:${pct}%;"></div></div>
                </td>
                <td class="num">${fmtNum(x.qty_sold)}</td>
                <td class="num">${fmtMoney(x.revenue)}</td>
              </tr>
            `;
          }).join('')}
        </tbody>
      </table>
    `;
  }

  function renderTopTables(tables) {
    const box = $('top-tables-box');
    if (!tables || tables.length === 0) {
      box.innerHTML = `<div class="empty-state">${tr('reports.no_data', 'No order activity in selected range')}</div>`;
      return;
    }

    box.innerHTML = `
      <table class="report-table">
        <thead>
          <tr>
            <th>${tr('reports.col_table', 'Table')}</th>
            <th class="num">${tr('reports.col_orders', 'Orders')}</th>
            <th class="num">${tr('reports.col_revenue', 'Revenue')}</th>
          </tr>
        </thead>
        <tbody>
          ${tables.map((tb) => `
            <tr>
              <td><strong>${tb.table_number}</strong>${tb.label ? ` · ${tb.label}` : ''}</td>
              <td class="num">${fmtNum(tb.orders_count)}</td>
              <td class="num">${fmtMoney(tb.revenue)}</td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    `;
  }

  function renderReport(data) {
    state.data = data;
    $('period-label').textContent = `${data.fromDate} – ${data.toDate}`;
    $('kpi-period-sub').textContent = `${data.fromDate} – ${data.toDate}`;
    animateValue($('kpi-revenue'), data.kpis.grossRevenue, (v) => fmtMoney(Math.round(v)));
    animateValue($('kpi-orders'), data.kpis.totalOrders, (v) => fmtNum(Math.round(v)));
    $('kpi-paid-sub').textContent = `${fmtNum(data.kpis.paidOrders)} paid`;
    animateValue($('kpi-aov'), data.kpis.avgOrderValue, (v) => fmtMoney(Math.round(v)));
    animateValue($('kpi-items'), data.kpis.itemsSold, (v) => fmtNum(Math.round(v)));
    $('trend-meta').textContent = `${fmtNum(data.series.length)}d`;

    renderTrendChart(data.series);
    renderPaymentBars(data.paymentMethods);
    renderTopItems(data.topItems);
    renderTopTables(data.topTables);
  }

  async function loadSettingsCurrency() {
    try {
      const res = await fetch('/api/public/settings');
      if (res.ok) {
        const s = await res.json();
        if (s && s.currency_symbol) state.currencySymbol = s.currency_symbol;
      }
    } catch {}
  }

  async function refresh() {
    const qs = buildQueryString();
    const res = await fetch(`/api/admin/reports/summary?${qs}`);
    if (res.status === 401) {
      if (!isEmbedded) window.location.href = '/admin/';
      return;
    }
    if (!res.ok) return;
    const data = await res.json();
    renderReport(data);
  }

  async function exportExcel() {
    try {
      const res = await fetch(`/api/admin/reports/export.xlsx?${buildQueryString()}`);
      if (res.status === 401) {
        if (!isEmbedded) window.location.href = '/admin/';
        return;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      const disp = res.headers.get('Content-Disposition') || '';
      const match = disp.match(/filename="([^"]+)"/);
      const filename = match ? match[1] : `waiterless-report-${state.range}.xlsx`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      alert(`Failed to export Excel report: ${err.message}`);
    }
  }

  function printReport() {
    window.print();
  }

  if (isEmbedded) {
    if ($('embedded-csv-btn')) $('embedded-csv-btn').style.display = 'inline-flex';
    if ($('embedded-print-btn')) $('embedded-print-btn').style.display = 'inline-flex';
  }

  document.querySelectorAll('.range-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.range-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.range = btn.dataset.range;
      $('custom-dates').style.display = state.range === 'custom' ? 'flex' : 'none';
      if (state.range !== 'custom') refresh();
    });
  });

  $('apply-custom-btn').addEventListener('click', () => {
    state.from = $('from-date').value;
    state.to = $('to-date').value;
    if (state.from && state.to) refresh();
  });

  $('export-csv-btn').addEventListener('click', exportExcel);
  $('print-btn').addEventListener('click', printReport);
  if ($('embedded-csv-btn')) $('embedded-csv-btn').addEventListener('click', exportExcel);
  if ($('embedded-print-btn')) $('embedded-print-btn').addEventListener('click', printReport);

  const langSel = $('lang-select');
  function syncLangUi() {
    if (window.applyTranslations) window.applyTranslations();
    if (langSel && window.i18n && window.i18n.getLang) {
      langSel.value = window.i18n.getLang();
    }
    if (state.data) renderReport(state.data);
  }

  if (langSel) {
    langSel.addEventListener('change', async () => {
      if (window.i18n && window.i18n.setLang) {
        await window.i18n.setLang(langSel.value);
        syncLangUi();
      }
    });
  }

  document.addEventListener('reports:i18n-ready', async () => {
    if (window.i18n && window.i18n.initI18n) {
      await window.i18n.initI18n();
      syncLangUi();
    }
  });

  (async function init() {
    if (window.i18n && window.i18n.initI18n) {
      await window.i18n.initI18n();
      syncLangUi();
    }
    await loadSettingsCurrency();
    await refresh();
  })();
})();
