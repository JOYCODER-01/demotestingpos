// ======================= PURCHASING + PRODUCT IN / OUT LEDGER =======================
// Loaded after app.js and uses its helpers (S, api, modal, esc, money, toast, $, $$, confirmBox, moveBadge, adjustStock, ...).

const PO_STATUS = {
  draft: ['Draft', ''], pending: ['Awaiting approval', 'warn'], approved: ['Approved', 'primary'], ordered: ['Ordered', 'primary'],
  partial: ['Partly received', 'warn'], received: ['Received', 'ok'], rejected: ['Rejected', 'danger'], cancelled: ['Cancelled', 'danger'],
};
const REQ_STATUS = { pending: ['Pending', 'warn'], approved: ['Approved', 'ok'], rejected: ['Rejected', 'danger'], cancelled: ['Cancelled', ''] };
const pill = (map, k) => { const m = map[k] || [k, '']; return `<span class="badge ${m[1]}">${esc(m[0])}</span>`; };
const sgn = (n) => (n > 0 ? '+' : '') + n;
const isAdminUser = () => S.user && S.user.role === 'admin';
const dayOf = (s) => String(s || '').slice(0, 10);

// red number on the Purchasing tab: things waiting for approval
async function refreshPurchasingBadge() {
  const b = $('#nav button[data-view=purchasing]');
  if (!b) return;
  try {
    const s = await api('/purchasing/summary');
    let tag = $('.nbadge', b);
    if (!s.awaiting_approval) { if (tag) tag.remove(); return; }
    if (!tag) { tag = document.createElement('span'); tag.className = 'nbadge'; b.appendChild(tag); }
    tag.textContent = s.awaiting_approval;
    tag.title = s.admin ? 'Waiting for your approval' : 'Waiting for an admin to approve';
  } catch {}
}

function csvDownload(name, rows) {
  const cell = (v) => { const s = v === null || v === undefined ? '' : String(v); return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  const blob = new Blob(['﻿' + rows.map((r) => r.map(cell).join(',')).join('\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// one line of text (with a title); resolves to the text or null
function askText(title, label, { required = true, okLabel = 'Confirm', danger = false, value = '' } = {}) {
  return new Promise((resolve) => {
    let done = false;
    modal({
      title, size: 'narrow',
      body: `<div class="stack"><label>${esc(label)}<textarea id="at-in" rows="3" maxlength="300">${esc(value)}</textarea></label><div class="form-error" id="at-err"></div></div>`,
      footer: `<button class="btn" data-close>Cancel</button><button class="btn ${danger ? 'danger' : 'primary'}" id="at-ok">${esc(okLabel)}</button>`,
      onMount: (el, close) => $('#at-ok', el).addEventListener('click', () => {
        const v = $('#at-in', el).value.trim();
        if (required && !v) { $('#at-err', el).textContent = 'Please write a short reason.'; return; }
        done = true; resolve(v); close();
      }),
      onClose: () => { if (!done) resolve(null); },
    });
  });
}

function pickProduct(onPick, { title = 'Choose a product', exclude = [] } = {}) {
  modal({
    title, size: '',
    body: `<input id="pp-q" type="search" placeholder="Search name, SKU or barcode…" style="width:100%;margin-bottom:8px" /><div id="pp-list"></div>`,
    onMount: (el, close) => {
      const draw = () => {
        const q = $('#pp-q', el).value.trim().toLowerCase();
        const list = S.products.filter((p) => !exclude.includes(p.id) && (!q || p.name.toLowerCase().includes(q) || p.sku.toLowerCase().includes(q) || (p.barcode || '').includes(q))).slice(0, 40);
        $('#pp-list', el).innerHTML = list.map((p) => `<button type="button" class="pp-row" data-id="${p.id}"><span><b>${esc(p.name)}</b><small>${esc(p.sku)}${p.category_name ? ' · ' + esc(p.category_name) : ''}</small></span><span class="muted">${p.stock} in stock</span></button>`).join('') || '<div class="empty">No products found.</div>';
        $$('.pp-row', el).forEach((b) => b.addEventListener('click', () => { const p = S.products.find((x) => x.id === +b.dataset.id); close(); onPick(p); }));
      };
      $('#pp-q', el).addEventListener('input', draw);
      $('#pp-q', el).addEventListener('keydown', (e) => { if (e.key === 'Enter') { const f = $('.pp-row', el); if (f) f.click(); } });
      draw();
    },
  });
}

// ======================= PRODUCT IN / OUT LEDGER =======================
async function productLedger(p) {
  const f = { from: '', to: '', missingOnly: false };
  let data = null;
  modal({
    title: `In / Out — ${p.name}`, size: 'xwide',
    body: `<div class="toolbar no-print" style="padding:0 0 12px;border:0">
        <span style="display:flex;gap:6px;flex-wrap:wrap">${[['30', 'Last 30 days'], ['90', 'Last 90 days'], ['year', 'This year'], ['all', 'All time']].map(([k, l]) => `<button class="btn sm" data-pre="${k}">${l}</button>`).join('')}</span>
        <label class="check">From <input type="date" id="lg-from" /></label><label class="check">To <input type="date" id="lg-to" /></label>
        <label class="check"><input type="checkbox" id="lg-miss" /> Only missing (theft, damage, loss)</label>
        <span class="spacer"></span><button class="btn" id="lg-csv">Export CSV</button><button class="btn" id="lg-print">Print</button></div>
      <div id="lg-head" style="margin-bottom:10px"></div><div id="lg-kpis" class="kpis"></div>
      <div class="table-wrap lg-scroll" style="max-height:52vh"><table><thead><tr><th>Date</th><th>What happened</th><th>Reference / note</th><th class="num">IN</th><th class="num">OUT</th><th class="num">Balance</th><th>By</th></tr></thead><tbody id="lg-body"></tbody></table></div>
      <p class="muted" style="font-size:12px;margin:10px 0 0">Balance = opening + every IN − every OUT, in the order they happened. IN: received, returned, opening stock, count corrections up. OUT: sold, theft, damage, loss, count corrections down.</p>`,
    onMount: (el) => {
      const load = async () => {
        const qs = new URLSearchParams();
        if (f.from) qs.set('from', f.from);
        if (f.to) qs.set('to', f.to);
        try { data = await api(`/products/${p.id}/ledger?${qs}`); } catch (e) { return toast(e.message, 'error'); }
        const d = data;
        $('#lg-head', el).innerHTML = `<b>${esc(d.product.name)}</b> <span class="muted">· ${esc(d.product.sku)}${d.product.category_name ? ' · ' + esc(d.product.category_name) : ''} · stock now <b style="color:var(--text)">${d.product.stock}</b> · cost ${money(d.product.cost)}</span>`;
        $('#lg-kpis', el).innerHTML = `
          <div class="card kpi"><div class="k">Opening</div><div class="v">${d.opening}</div><div class="s">${f.from ? 'on ' + esc(f.from) : 'before the first record'}</div></div>
          <div class="card kpi"><div class="k">Total IN</div><div class="v" style="color:var(--ok)">+${d.in_total}</div><div class="s">units added</div></div>
          <div class="card kpi"><div class="k">Total OUT</div><div class="v" style="color:var(--danger)">−${d.out_total}</div><div class="s">units removed</div></div>
          <div class="card kpi"><div class="k">Closing</div><div class="v">${d.closing}</div><div class="s">${d.opening} + ${d.in_total} − ${d.out_total}</div></div>
          <div class="card kpi"><div class="k">Missing</div><div class="v" style="color:${d.missing_qty ? 'var(--danger)' : 'inherit'}">${d.missing_qty}</div><div class="s">${money(d.missing_value)} at cost</div></div>`;
        const rows = d.rows.filter((r) => !f.missingOnly || ['theft', 'damage', 'loss'].includes(r.type)).slice().reverse();
        $('#lg-body', el).innerHTML = rows.map((r) => `<tr>
          <td style="white-space:nowrap">${esc(fmtDT(r.created_at))}</td><td>${moveBadge(r.type)}</td>
          <td>${r.ref ? `<span class="mono">${esc(r.ref)}</span>` : ''}${r.ref && (r.note || r.reason) ? ' · ' : ''}<span class="muted">${esc(r.note || (r.ref ? '' : r.reason) || '')}</span></td>
          <td class="num" style="color:var(--ok)">${r.in ? '+' + r.in : '<span class="muted">·</span>'}</td>
          <td class="num" style="color:var(--danger)">${r.out ? '−' + r.out : '<span class="muted">·</span>'}</td>
          <td class="num"><b>${r.balance}</b></td><td>${esc(r.user_name || '')}</td></tr>`).join('')
          + (f.missingOnly ? '' : `<tr style="background:var(--surface-2)"><td colspan="5"><b>Opening balance</b></td><td class="num"><b>${d.opening}</b></td><td></td></tr>`)
          || '<tr><td colspan="7" class="empty">Nothing moved in this period.</td></tr>';
        if (!rows.length) $('#lg-body', el).innerHTML = '<tr><td colspan="7" class="empty">Nothing moved in this period.</td></tr>';
      };
      const setRange = (a, b) => { f.from = a; f.to = b; $('#lg-from', el).value = a; $('#lg-to', el).value = b; load(); };
      $$('[data-pre]', el).forEach((b) => b.addEventListener('click', () => {
        const k = b.dataset.pre, d = new Date();
        if (k === 'all') setRange('', '');
        else if (k === 'year') setRange(isoDate(new Date(d.getFullYear(), 0, 1)), today());
        else setRange(isoDate(new Date(d.getFullYear(), d.getMonth(), d.getDate() - (+k - 1))), today());
      }));
      $('#lg-from', el).addEventListener('change', (e) => { f.from = e.target.value; load(); });
      $('#lg-to', el).addEventListener('change', (e) => { f.to = e.target.value; load(); });
      $('#lg-miss', el).addEventListener('change', (e) => { f.missingOnly = e.target.checked; load(); });
      $('#lg-print', el).addEventListener('click', () => window.print());
      $('#lg-csv', el).addEventListener('click', () => {
        if (!data) return;
        csvDownload(`ledger_${data.product.sku}.csv`, [['Date', 'Type', 'Reference', 'Note', 'IN', 'OUT', 'Balance', 'By'],
          ['', 'Opening balance', '', '', '', '', data.opening, ''],
          ...data.rows.map((r) => [r.created_at, (MOVE_LABEL[r.type] || [r.type])[0], r.ref || '', r.note || r.reason || '', r.in || '', r.out || '', r.balance, r.user_name || '']),
          ['', 'TOTAL', '', '', data.in_total, data.out_total, data.closing, '']]);
      });
      load();
    },
  });
}

// ======================= PURCHASING PAGE =======================
async function viewPurchasing(root) {
  S.products = await api('/products');
  const admin = isAdminUser();
  let tab = S.pvTab || 'pos';
  root.innerHTML = `<div class="page-h"><h1>Purchasing</h1><span class="spacer"></span><div class="row" id="pv-actions"></div></div>
    <div class="row" style="margin-bottom:12px;justify-content:flex-start;flex-wrap:wrap">
      <button class="btn" data-tab="pos">🧾 Purchase orders</button><button class="btn" data-tab="requests">📝 Stock requests</button><button class="btn" data-tab="suppliers">🚚 Suppliers</button></div>
    <div id="pv-body"></div>`;
  const body = $('#pv-body', root);
  const show = (t) => {
    tab = S.pvTab = t;
    $$('[data-tab]', root).forEach((b) => b.classList.toggle('primary', b.dataset.tab === t));
    ({ pos: drawPOs, requests: drawRequests, suppliers: drawSuppliers })[t](body, $('#pv-actions', root));
  };
  $$('[data-tab]', root).forEach((b) => b.addEventListener('click', () => show(b.dataset.tab)));
  show(tab);
  refreshPurchasingBadge();
}

// ---------------------- stock requests ----------------------
async function drawRequests(host, actions) {
  const admin = isAdminUser();
  const f = { status: 'pending' };
  actions.innerHTML = `<button class="btn primary" id="rq-new">${admin ? '+ Adjust stock' : '+ Request a stock change'}</button>`;
  $('#rq-new', actions).addEventListener('click', () => pickProduct((p) => adjustStock(p, () => { load(); refreshPurchasingBadge(); }), { title: admin ? 'Adjust stock for…' : 'Request a stock change for…' }));
  host.innerHTML = `${S.settings.stock_approval === '0' ? '<div class="card" style="padding:10px 14px;margin-bottom:12px"><span class="muted">Approval is switched <b>off</b>, so managers change stock directly. Switch it on in Settings → Features &amp; permissions → Stock control.</span></div>' : ''}
    <div class="card"><div class="toolbar"><span id="rq-chips" style="display:flex;gap:6px;flex-wrap:wrap"></span><span class="spacer"></span><span class="muted" id="rq-count"></span></div>
    <div class="table-wrap"><table><thead><tr><th>Request</th><th>Product</th><th>What</th><th class="num">Change</th><th class="num">Stock now</th><th>Note</th><th>Asked by</th><th>Status</th><th></th></tr></thead><tbody id="rq-body"></tbody></table></div></div>`;
  const chips = [['pending', 'Pending'], ['approved', 'Approved'], ['rejected', 'Rejected'], ['cancelled', 'Cancelled'], ['', 'All']];
  const drawChips = () => { $('#rq-chips', host).innerHTML = chips.map(([k, l]) => `<button class="btn sm ${f.status === k ? 'primary' : ''}" data-st="${k}">${l}</button>`).join(''); $$('[data-st]', host).forEach((b) => b.addEventListener('click', () => { f.status = b.dataset.st; drawChips(); load(); })); };
  drawChips();
  async function load() {
    let rows = [];
    try { rows = await api(`/stock-requests${f.status ? '?status=' + f.status : ''}`); } catch (e) { return toast(e.message, 'error'); }
    $('#rq-count', host).textContent = `${rows.length} shown${admin ? '' : ' · your requests'}`;
    $('#rq-body', host).innerHTML = rows.map((r) => `<tr>
      <td><span class="mono">${esc(r.req_no)}</span><div class="muted" style="font-size:12px">${esc(fmtDT(r.created_at))}</div></td>
      <td><b>${esc(r.product_name)}</b><div class="muted" style="font-size:12px">${esc(r.sku)}</div></td><td>${moveBadge(r.type)}</td>
      <td class="num"><b style="color:${r.change < 0 ? 'var(--danger)' : 'var(--ok)'}">${sgn(r.change)}</b></td><td class="num">${r.product_stock}</td>
      <td style="max-width:240px">${esc(r.note || '')}</td><td>${esc(r.requested_by_name)}</td>
      <td>${pill(REQ_STATUS, r.status)}${r.decided_by_name ? `<div class="muted" style="font-size:12px">${esc(r.decided_by_name)} · ${esc(fmtDT(r.decided_at))}</div>` : ''}${r.decision_note ? `<div class="muted" style="font-size:12px">“${esc(r.decision_note)}”</div>` : ''}</td>
      <td class="right" style="white-space:nowrap">${r.status === 'pending' ? `${admin ? `<button class="btn sm primary" data-ap="${r.id}">Approve</button> <button class="btn sm danger" data-rj="${r.id}">Reject</button>` : ''}${admin || r.requested_by === S.user.id ? ` <button class="btn sm ghost" data-cn="${r.id}" title="Withdraw this request">Withdraw</button>` : ''}` : ''}</td></tr>`).join('')
      || `<tr><td colspan="9" class="empty">${f.status === 'pending' ? 'Nothing is waiting for approval.' : 'No requests here.'}</td></tr>`;
    const by = Object.fromEntries(rows.map((r) => [r.id, r]));
    const refresh = async () => { S.products = await api('/products'); await load(); refreshPurchasingBadge(); };
    $$('[data-ap]', host).forEach((b) => b.addEventListener('click', () => decideRequest(by[b.dataset.ap], refresh)));
    $$('[data-rj]', host).forEach((b) => b.addEventListener('click', async () => {
      const note = await askText('Reject request', 'Why is this being rejected?', { okLabel: 'Reject', danger: true });
      if (note === null) return;
      try { await api(`/stock-requests/${b.dataset.rj}/reject`, { method: 'POST', body: { note } }); toast('Request rejected', 'ok'); refresh(); } catch (e) { toast(e.message, 'error'); }
    }));
    $$('[data-cn]', host).forEach((b) => b.addEventListener('click', async () => {
      if (!(await confirmBox('Withdraw this request?', 'Withdraw', true))) return;
      try { await api(`/stock-requests/${b.dataset.cn}/cancel`, { method: 'POST' }); toast('Request withdrawn', 'ok'); refresh(); } catch (e) { toast(e.message, 'error'); }
    }));
  }
  await load();
}

function decideRequest(r, done) {
  modal({
    title: `Approve ${r.req_no}`, size: 'narrow',
    body: `<div class="stack"><div><b>${esc(r.product_name)}</b> <span class="muted">· ${esc(r.sku)}</span></div>
      <div>${moveBadge(r.type)} asked by <b>${esc(r.requested_by_name)}</b>${r.note ? `<div class="muted" style="margin-top:4px">“${esc(r.note)}”</div>` : ''}</div>
      <label>Change in stock (you can correct it)<input id="dc-n" type="number" step="1" value="${r.change}" /></label>
      <div class="muted" id="dc-prev"></div>
      <label>Note (optional)<input id="dc-note" maxlength="300" /></label><div class="form-error" id="dc-err"></div></div>`,
    footer: '<button class="btn" data-close>Cancel</button><button class="btn primary" id="dc-ok">Approve and update stock</button>',
    onMount: (el, close) => {
      const prev = () => { const c = Number($('#dc-n', el).value) || 0; $('#dc-prev', el).innerHTML = `Stock now <b>${r.product_stock}</b> → after approval <b style="color:${r.product_stock + c < 0 ? 'var(--danger)' : 'inherit'}">${r.product_stock + c}</b>`; };
      $('#dc-n', el).addEventListener('input', prev); prev();
      $('#dc-ok', el).addEventListener('click', async () => {
        try { await api(`/stock-requests/${r.id}/approve`, { method: 'POST', body: { change: Number($('#dc-n', el).value), note: $('#dc-note', el).value } }); toast('Approved — stock updated', 'ok'); close(); done(); }
        catch (e) { $('#dc-err', el).textContent = e.message; }
      });
    },
  });
}

// ---------------------- suppliers ----------------------
async function drawSuppliers(host, actions) {
  const admin = isAdminUser();
  actions.innerHTML = '<button class="btn primary" id="sp-new">+ New supplier</button>';
  host.innerHTML = `<div class="card"><div class="table-wrap"><table><thead><tr><th>Supplier</th><th>Contact</th><th>Phone</th><th>Email</th><th class="num">Orders</th><th></th></tr></thead><tbody id="sp-body"></tbody></table></div></div>`;
  const load = async () => {
    const rows = await api('/suppliers?all=1');
    $('#sp-body', host).innerHTML = rows.map((s) => `<tr><td><b>${esc(s.name)}</b>${s.active ? '' : ' <span class="badge">Archived</span>'}<div class="muted" style="font-size:12px">${esc(s.address || '')}</div></td>
      <td>${esc(s.contact || '')}</td><td>${esc(s.phone || '')}</td><td>${esc(s.email || '')}</td><td class="num">${s.po_count}</td>
      <td class="right" style="white-space:nowrap"><button class="btn sm" data-e="${s.id}">Edit</button>${admin ? ` <button class="btn sm ghost" data-d="${s.id}" title="Delete">🗑</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="6" class="empty">No suppliers yet. Add the companies you buy from.</td></tr>';
    const by = Object.fromEntries(rows.map((s) => [s.id, s]));
    $$('[data-e]', host).forEach((b) => b.addEventListener('click', () => supplierForm(by[b.dataset.e], load)));
    $$('[data-d]', host).forEach((b) => b.addEventListener('click', async () => {
      if (!(await confirmBox('Delete this supplier? If it has purchase orders it is archived instead.', 'Delete', true))) return;
      try { const r = await api(`/suppliers/${b.dataset.d}`, { method: 'DELETE' }); toast(r.archived ? 'Supplier archived (has purchase orders)' : 'Supplier deleted', 'ok'); load(); } catch (e) { toast(e.message, 'error'); }
    }));
  };
  $('#sp-new', actions).addEventListener('click', () => supplierForm(null, load));
  await load();
}

function supplierForm(s, done) {
  modal({
    title: s ? `Edit ${s.name}` : 'New supplier',
    body: `<form id="sf" class="stack"><label>Name *<input name="name" required value="${esc(s?.name)}" /></label>
      <div class="grid2"><label>Contact person<input name="contact" value="${esc(s?.contact)}" /></label><label>Phone<input name="phone" value="${esc(s?.phone)}" /></label></div>
      <div class="grid2"><label>Email<input name="email" type="email" value="${esc(s?.email)}" /></label><label>Address<input name="address" value="${esc(s?.address)}" /></label></div>
      <label>Notes<input name="notes" value="${esc(s?.notes)}" /></label>
      ${s ? `<label class="check"><input type="checkbox" name="active" ${s.active ? 'checked' : ''} /> Active (can be chosen on new orders)</label>` : ''}
      <div class="form-error" id="sf-err"></div></form>`,
    footer: '<button class="btn" data-close>Cancel</button><button class="btn primary" id="sf-ok">Save</button>',
    onMount: (el, close) => $('#sf-ok', el).addEventListener('click', async () => {
      const f = $('#sf', el);
      if (!f.reportValidity()) return;
      const body = Object.fromEntries(new FormData(f));
      if (s) body.active = f.active.checked;
      try { const r = await api(s ? `/suppliers/${s.id}` : '/suppliers', { method: s ? 'PUT' : 'POST', body }); toast('Supplier saved', 'ok'); close(); done(r); }
      catch (e) { $('#sf-err', el).textContent = e.message; }
    }),
  });
}

// ---------------------- purchase orders ----------------------
async function drawPOs(host, actions) {
  const admin = isAdminUser();
  const f = { status: '', q: '' };
  let all = [];
  actions.innerHTML = '<button class="btn primary" id="po-new">+ New purchase order</button>';
  $('#po-new', actions).addEventListener('click', () => poForm(null, (po) => { load(); refreshPurchasingBadge(); if (po) poDetail(po.id, reload); }));
  host.innerHTML = `<div class="card"><div class="toolbar"><input id="po-q" class="grow" type="search" placeholder="Search PO number or supplier…" /></div>
    <div class="toolbar" style="padding-top:0"><span id="po-chips" style="display:flex;gap:6px;flex-wrap:wrap"></span></div>
    <div class="table-wrap"><table><thead><tr><th>PO</th><th>Supplier</th><th class="num">Lines</th><th class="num">Total</th><th>Received</th><th>Status</th><th>Raised by</th><th>Expected</th></tr></thead><tbody id="po-body"></tbody></table></div></div>`;
  const reload = () => { load(); refreshPurchasingBadge(); };
  const draw = () => {
    const counts = {};
    all.forEach((p) => { counts[p.status] = (counts[p.status] || 0) + 1; });
    const chips = [['', 'All'], ['pending', 'Awaiting approval'], ['draft', 'Draft'], ['approved', 'Approved'], ['ordered', 'Ordered'], ['partial', 'Partly received'], ['received', 'Received'], ['rejected', 'Rejected'], ['cancelled', 'Cancelled']];
    $('#po-chips', host).innerHTML = chips.map(([k, l]) => `<button class="btn sm ${f.status === k ? 'primary' : ''}" data-st="${k}">${l}${k ? ` <span class="muted">${counts[k] || 0}</span>` : ` <span class="muted">${all.length}</span>`}</button>`).join('');
    $$('[data-st]', host).forEach((b) => b.addEventListener('click', () => { f.status = b.dataset.st; draw(); }));
    const q = f.q.toLowerCase();
    const rows = all.filter((p) => (!f.status || p.status === f.status) && (!q || p.po_no.toLowerCase().includes(q) || (p.supplier_name || '').toLowerCase().includes(q)));
    $('#po-body', host).innerHTML = rows.map((p) => `<tr class="clickable" data-po="${p.id}" style="cursor:pointer"><td><b class="mono">${esc(p.po_no)}</b><div class="muted" style="font-size:12px">${esc(dayOf(p.created_at))}</div></td>
      <td>${esc(p.supplier_name || '—')}</td><td class="num">${p.line_count}</td><td class="num"><b>${money(p.total)}</b></td>
      <td>${p.units_ordered ? `${p.units_received}/${p.units_ordered}` : ''}</td><td>${pill(PO_STATUS, p.status)}</td><td>${esc(p.requested_by_name)}</td><td>${esc(p.expected_date || '')}</td></tr>`).join('')
      || '<tr><td colspan="8" class="empty">No purchase orders here. Use “+ New purchase order” to ask a supplier for stock.</td></tr>';
    $$('[data-po]', host).forEach((r) => r.addEventListener('click', () => poDetail(+r.dataset.po, reload)));
  };
  async function load() { try { all = await api('/purchase-orders'); } catch (e) { return toast(e.message, 'error'); } draw(); }
  $('#po-q', host).addEventListener('input', (e) => { f.q = e.target.value; draw(); });
  if (admin) { f.status = ''; }
  await load();
  if (admin && all.some((p) => p.status === 'pending')) { f.status = 'pending'; draw(); }
}

function poForm(po, done) {
  const admin = isAdminUser();
  const approvalOff = S.settings.po_approval === '0';
  let suppliers = [];
  const items = po ? po.items.map((i) => ({ product_id: i.product_id, name: i.name, sku: i.sku, qty: i.qty_ordered, unit_cost: i.unit_cost, received: i.qty_received })) : [];
  const editingOpen = po && po.status !== 'draft'; // admin editing an approved / ordered PO
  api('/suppliers').then((list) => { suppliers = list; }).then(() => {
    modal({
      title: po ? `Edit ${po.po_no}` : 'New purchase order', size: 'xwide',
      body: `<div class="stack">
        <div class="grid3"><label>Supplier *<div class="row"><select id="pf-sup" class="grow"></select><button type="button" class="btn" id="pf-supnew" title="Add a supplier">+</button></div></label>
          <label>Expected delivery<input id="pf-date" type="date" value="${esc(po?.expected_date || '')}" /></label>
          <label>Notes for the supplier<input id="pf-notes" maxlength="400" value="${esc(po?.notes || '')}" /></label></div>
        <div class="row" style="justify-content:flex-start;flex-wrap:wrap"><button type="button" class="btn" id="pf-add">+ Add product</button><button type="button" class="btn" id="pf-low">+ Add low-stock products</button></div>
        <div class="table-wrap" style="max-height:44vh"><table><thead><tr><th>Product</th><th class="num">In stock</th><th class="num" style="width:110px">Quantity</th><th class="num" style="width:130px">Unit cost</th><th class="num">Line total</th><th></th></tr></thead><tbody id="pf-items"></tbody>
          <tfoot><tr style="font-weight:800"><td colspan="4" class="right">Total</td><td class="num" id="pf-total"></td><td></td></tr></tfoot></table></div>
        <div class="form-error" id="pf-err"></div></div>`,
      footer: po && editingOpen
        ? '<button class="btn" data-close>Cancel</button><button class="btn primary" id="pf-save" data-action="">Save changes</button>'
        : `<button class="btn" data-close>Cancel</button><button class="btn" id="pf-draft" data-action="draft">Save as draft</button>${admin ? '<button class="btn primary" id="pf-save" data-action="approve">Save &amp; approve</button>' : `<button class="btn primary" id="pf-save" data-action="submit">${approvalOff ? 'Submit (approved automatically)' : 'Submit for approval'}</button>`}`,
      onMount: (el, close) => {
        const supSel = $('#pf-sup', el);
        const fillSup = (sel) => { supSel.innerHTML = '<option value="">— choose a supplier —</option>' + suppliers.map((s) => `<option value="${s.id}" ${String(sel) === String(s.id) ? 'selected' : ''}>${esc(s.name)}</option>`).join(''); };
        fillSup(po?.supplier_id);
        const draw = () => {
          $('#pf-items', el).innerHTML = items.map((it, i) => {
            const p = S.products.find((x) => x.id === it.product_id);
            return `<tr><td><b>${esc(it.name)}</b><div class="muted" style="font-size:12px">${esc(it.sku)}${it.received ? ` · ${it.received} already received` : ''}</div></td><td class="num">${p ? p.stock : '—'}</td>
              <td class="num"><input type="number" min="${it.received || 1}" step="1" value="${it.qty}" data-q="${i}" style="width:90px;text-align:right" /></td>
              <td class="num"><input type="number" min="0" step="0.01" value="${it.unit_cost}" data-c="${i}" style="width:110px;text-align:right" /></td>
              <td class="num" data-lt="${i}">${money(it.qty * it.unit_cost)}</td><td class="right">${it.received ? '' : `<button class="btn sm ghost" data-rm="${i}" title="Remove">×</button>`}</td></tr>`;
          }).join('') || '<tr><td colspan="6" class="empty">Add the products you want to order.</td></tr>';
          $('#pf-total', el).textContent = money(items.reduce((a, it) => a + it.qty * it.unit_cost, 0));
          $$('[data-q]', el).forEach((inp) => inp.addEventListener('input', () => { const it = items[+inp.dataset.q]; it.qty = Math.max(0, Math.trunc(Number(inp.value) || 0)); sums(inp.dataset.q); }));
          $$('[data-c]', el).forEach((inp) => inp.addEventListener('input', () => { const it = items[+inp.dataset.c]; it.unit_cost = Math.max(0, Number(inp.value) || 0); sums(inp.dataset.c); }));
          $$('[data-rm]', el).forEach((b) => b.addEventListener('click', () => { items.splice(+b.dataset.rm, 1); draw(); }));
        };
        const sums = (i) => { const it = items[i]; $(`[data-lt="${i}"]`, el).textContent = money(it.qty * it.unit_cost); $('#pf-total', el).textContent = money(items.reduce((a, x) => a + x.qty * x.unit_cost, 0)); };
        const add = (p, qty) => {
          const ex = items.find((x) => x.product_id === p.id);
          if (ex) { ex.qty += qty || 1; return; }
          items.push({ product_id: p.id, name: p.name, sku: p.sku, qty: qty || 1, unit_cost: p.cost || 0, received: 0 });
        };
        $('#pf-add', el).addEventListener('click', () => pickProduct((p) => { add(p, 1); draw(); }, { title: 'Add a product to the order', exclude: items.map((x) => x.product_id) }));
        $('#pf-low', el).addEventListener('click', async () => {
          try {
            const low = await api('/products?low=1');
            let n = 0;
            for (const p of low) if (!items.some((x) => x.product_id === p.id)) { add(p, Math.max(1, p.low_stock_threshold * 2 - p.stock)); n++; }
            draw(); toast(n ? `${n} low-stock product${n === 1 ? '' : 's'} added — adjust the quantities` : 'No other products are low on stock', n ? 'ok' : '');
          } catch (e) { toast(e.message, 'error'); }
        });
        $('#pf-supnew', el).addEventListener('click', () => supplierForm(null, (s) => { suppliers.push(s); fillSup(s.id); }));
        draw();
        const save = async (action) => {
          const body = { supplier_id: supSel.value || null, expected_date: $('#pf-date', el).value, notes: $('#pf-notes', el).value, items: items.map((i) => ({ product_id: i.product_id, qty: i.qty, unit_cost: i.unit_cost })), action: action || undefined };
          try {
            const r = await api(po ? `/purchase-orders/${po.id}` : '/purchase-orders', { method: po ? 'PUT' : 'POST', body });
            toast(po ? 'Purchase order updated' : `${r.po_no} saved — ${PO_STATUS[r.status][0].toLowerCase()}`, 'ok'); close(); done(r);
          } catch (e) { $('#pf-err', el).textContent = e.message; }
        };
        $$('[data-action]', el).forEach((b) => b.addEventListener('click', () => save(b.dataset.action)));
      },
    });
  }).catch((e) => toast(e.message, 'error'));
}

async function poDetail(id, done) {
  let po;
  try { po = await api(`/purchase-orders/${id}`); } catch (e) { return toast(e.message, 'error'); }
  const admin = isAdminUser(), owner = po.requested_by === S.user.id, st = po.status;
  const approvalOff = S.settings.po_approval === '0';
  const btn = (k, label, cls = '') => `<button class="btn ${cls}" data-act="${k}">${label}</button>`;
  const acts = [];
  if (st === 'draft' && (owner || admin)) acts.push(btn('edit', 'Edit'), btn('submit', approvalOff ? 'Submit' : 'Submit for approval', 'primary'));
  if (admin && ['draft', 'pending'].includes(st)) acts.push(btn('approve', 'Approve', 'primary'));
  if (admin && st === 'pending') acts.push(btn('reject', 'Reject', 'danger'));
  if (admin && ['pending', 'approved', 'ordered', 'partial'].includes(st)) acts.push(btn('edit', 'Edit'));
  if (st === 'approved') acts.push(btn('order', 'Mark as ordered', 'primary'));
  if (['approved', 'ordered', 'partial'].includes(st)) acts.push(btn('receive', '📥 Receive goods', 'primary'));
  if (admin && st === 'partial') acts.push(btn('close', 'Close short'));
  if (!['received', 'cancelled'].includes(st) && (admin || (owner && ['draft', 'pending'].includes(st)))) acts.push(btn('cancel', st === 'pending' && !admin ? 'Withdraw' : 'Cancel PO', 'danger'));
  if ((admin && ['draft', 'cancelled', 'rejected'].includes(st)) || (owner && st === 'draft')) acts.push(btn('delete', '🗑 Delete', 'ghost'));
  const ev = { created: 'Created', submitted: 'Sent for approval', approved: 'Approved', rejected: 'Rejected', ordered: 'Marked as ordered', 'partly received': 'Goods received (part)', received: 'Goods received', 'closed short': 'Closed short', cancelled: 'Cancelled', edited: 'Edited' };
  modal({
    title: `${po.po_no}`, size: 'xwide',
    body: `<div id="po-print">
      <div class="po-top"><div><h2 style="margin:0">Purchase order <span class="mono">${esc(po.po_no)}</span></h2><div class="muted">${esc(S.settings.store_name)} · raised ${esc(fmtDT(po.created_at))} by ${esc(po.requested_by_name)}</div></div><div>${pill(PO_STATUS, st)}</div></div>
      <div class="po-grid">
        <div><div class="k">Supplier</div><b>${esc(po.supplier_name || '—')}</b>${po.supplier_contact ? `<div>${esc(po.supplier_contact)}</div>` : ''}${po.supplier_phone ? `<div>${esc(po.supplier_phone)}</div>` : ''}${po.supplier_email ? `<div>${esc(po.supplier_email)}</div>` : ''}${po.supplier_address ? `<div class="muted">${esc(po.supplier_address)}</div>` : ''}</div>
        <div><div class="k">Expected delivery</div><b>${esc(po.expected_date || '—')}</b>${po.ordered_at ? `<div class="k" style="margin-top:8px">Ordered</div>${esc(fmtDT(po.ordered_at))}` : ''}${po.received_at ? `<div class="k" style="margin-top:8px">Fully received</div>${esc(fmtDT(po.received_at))}` : ''}</div>
        <div><div class="k">${st === 'rejected' ? 'Rejected by' : 'Approved by'}</div><b>${esc(po.approved_by_name || '—')}</b>${po.approved_at ? `<div>${esc(fmtDT(po.approved_at))}</div>` : ''}${po.decision_note ? `<div class="muted">“${esc(po.decision_note)}”</div>` : ''}</div>
        <div><div class="k">Notes</div>${esc(po.notes || '—')}</div></div>
      <div class="table-wrap"><table><thead><tr><th>Product</th><th class="num">Ordered</th><th class="num">Received</th><th class="num">Still to come</th><th class="num">Unit cost</th><th class="num">Line total</th></tr></thead><tbody>
        ${po.items.map((i) => `<tr><td><b>${esc(i.name)}</b><div class="muted" style="font-size:12px">${esc(i.sku)}</div></td><td class="num">${i.qty_ordered}</td><td class="num">${i.qty_received ? `<b style="color:var(--ok)">${i.qty_received}</b>` : '<span class="muted">0</span>'}</td><td class="num">${i.remaining ? i.remaining : '<span class="muted">·</span>'}</td><td class="num">${money(i.unit_cost)}</td><td class="num">${money(i.line_total)}</td></tr>`).join('')}</tbody>
        <tfoot><tr style="font-weight:800"><td colspan="5" class="right">Total</td><td class="num">${money(po.total)}</td></tr></tfoot></table></div>
      <div class="sec-t" style="margin-top:14px">Activity</div>
      <div class="po-log">${po.events.map((e) => `<div><span class="muted">${esc(fmtDT(e.created_at))}</span> <b>${esc(ev[e.action] || e.action)}</b> · ${esc(e.user_name || '')}${e.note ? ` <span class="muted">— ${esc(e.note)}</span>` : ''}</div>`).join('') || '<div class="muted">No activity yet.</div>'}</div></div>`,
    footer: `${acts.join('')}<span class="spacer"></span><button class="btn" id="po-print-btn">Print</button><button class="btn" data-close>Close</button>`,
    onMount: (el, close) => {
      const reopen = () => { close(); done && done(); poDetail(id, done); };
      const call = async (path, body, msg) => { try { await api(`/purchase-orders/${id}/${path}`, { method: 'POST', body: body || {} }); toast(msg, 'ok'); S.products = await api('/products'); reopen(); } catch (e) { toast(e.message, 'error'); } };
      $('#po-print-btn', el).addEventListener('click', () => window.print());
      const on = (k, fn) => $(`[data-act=${k}]`, el)?.addEventListener('click', fn);
      $$('[data-act=edit]', el).forEach((b) => b.addEventListener('click', () => { close(); poForm(po, () => { done && done(); poDetail(id, done); }); }));
      on('submit', () => call('submit', {}, approvalOff ? 'Submitted and approved' : 'Sent to an admin for approval'));
      on('approve', async () => { const note = await askText('Approve purchase order', 'Note for the record (optional)', { required: false, okLabel: 'Approve' }); if (note !== null) call('approve', { note }, `${po.po_no} approved`); });
      on('reject', async () => { const note = await askText('Reject purchase order', 'Why is it being rejected?', { okLabel: 'Reject', danger: true }); if (note !== null) call('reject', { note }, `${po.po_no} rejected`); });
      on('order', () => call('order', {}, 'Marked as ordered'));
      on('receive', () => receiveGoods(po, () => { close(); done && done(); poDetail(id, done); }));
      on('close', async () => { const note = await askText('Close short', 'The rest will not arrive. What happened? (optional)', { required: false, okLabel: 'Close the order' }); if (note !== null) call('close', { note }, 'Closed — nothing more is expected'); });
      on('cancel', async () => { const note = await askText('Cancel purchase order', 'Reason (optional)', { required: false, okLabel: 'Cancel the order', danger: true }); if (note !== null) call('cancel', { note }, `${po.po_no} cancelled`); });
      on('delete', async () => {
        if (!(await confirmBox(`Delete ${po.po_no} for good?`, 'Delete', true))) return;
        try { await api(`/purchase-orders/${id}`, { method: 'DELETE' }); toast('Deleted', 'ok'); close(); done && done(); } catch (e) { toast(e.message, 'error'); }
      });
    },
  });
}

function receiveGoods(po, done) {
  const open = po.items.filter((i) => i.remaining > 0);
  modal({
    title: `Receive goods — ${po.po_no}`, size: 'wide',
    body: `<div class="stack"><p class="muted" style="margin:0">Count what actually arrived. This adds to your stock now and shows as <b>IN</b> in each product's ledger.</p>
      <div class="table-wrap"><table><thead><tr><th>Product</th><th class="num">Ordered</th><th class="num">Already received</th><th class="num">Arrived now</th></tr></thead><tbody>
        ${open.map((i) => `<tr><td><b>${esc(i.name)}</b><div class="muted" style="font-size:12px">${esc(i.sku)} · cost ${money(i.unit_cost)}</div></td><td class="num">${i.qty_ordered}</td><td class="num">${i.qty_received}</td>
          <td class="num"><input type="number" min="0" max="${i.remaining}" step="1" value="${i.remaining}" data-rc="${i.id}" style="width:90px;text-align:right" /></td></tr>`).join('')}</tbody></table></div>
      <label class="check"><input type="checkbox" id="rc-cost" checked /> Update each product's cost to this order's unit cost</label>
      <label>Note (delivery note no., condition…)<input id="rc-note" maxlength="300" /></label><div class="form-error" id="rc-err"></div></div>`,
    footer: '<button class="btn" data-close>Cancel</button><button class="btn primary" id="rc-ok">Add to stock</button>',
    onMount: (el, close) => $('#rc-ok', el).addEventListener('click', async () => {
      const lines = $$('[data-rc]', el).map((i) => ({ item_id: +i.dataset.rc, qty: Math.trunc(Number(i.value) || 0) })).filter((l) => l.qty > 0);
      if (!lines.length) { $('#rc-err', el).textContent = 'Enter how many units arrived.'; return; }
      try {
        await api(`/purchase-orders/${po.id}/receive`, { method: 'POST', body: { lines, note: $('#rc-note', el).value, update_cost: $('#rc-cost', el).checked } });
        S.products = await api('/products'); toast('Stock updated', 'ok'); close(); done();
      } catch (e) { $('#rc-err', el).textContent = e.message; }
    }),
  });
}
