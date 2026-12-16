// End-to-end API test. Run with:  npm test
const os = require('os');
const path = require('path');
const fs = require('fs');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pos-test-'));
process.env.DATA_DIR = dir;

const app = require('./server');
const assert = require('assert');

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log('  ✓', name); }
  catch (e) { console.error('  ✗', name, '\n   ', e.message); process.exitCode = 1; }
};

(async () => {
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const call = async (p, { method = 'GET', body, token } = {}) => {
    const r = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const ct = r.headers.get('content-type') || '';
    return { status: r.status, data: ct.includes('json') ? await r.json() : await r.text() };
  };
  const login = async (u, p) => (await call('/auth/login', { method: 'POST', body: { username: u, password: p } })).data.token;

  console.log('\nPOS API tests');
  const admin = await login('admin', 'admin123');
  const manager = await login('manager', 'manager123');
  const cashier = await login('cashier', 'cashier123');
  // the older tests below change stock as a manager; the approval rules get their own tests further down
  await call('/settings', { method: 'PUT', token: admin, body: { stock_approval: '0' } });
  const prods = (await call('/products', { token: admin })).data;
  const P = (sku) => prods.find((p) => p.sku === sku);

  await test('rejects bad login and unauthenticated access', async () => {
    assert.strictEqual((await call('/auth/login', { method: 'POST', body: { username: 'admin', password: 'nope' } })).status, 401);
    assert.strictEqual((await call('/products')).status, 401);
  });

  await test('seed data present', () => { assert.ok(prods.length >= 20); });

  await test('barcode lookup', async () => {
    const r = await call(`/products/barcode/${P('BEV-001').barcode}`, { token: cashier });
    assert.strictEqual(r.data.sku, 'BEV-001');
    assert.strictEqual((await call('/products/barcode/000', { token: cashier })).status, 404);
  });

  let sale1;
  await test('checkout: taxed + untaxed items, cash change, stock decrement', async () => {
    const water = P('BEV-001'), bread = P('BAK-002');
    const r = await call('/sales', { method: 'POST', token: cashier, body: { items: [{ product_id: water.id, quantity: 2 }, { product_id: bread.id, quantity: 1 }], payment_method: 'cash', amount_tendered: 20 } });
    assert.strictEqual(r.status, 201, JSON.stringify(r.data));
    sale1 = r.data;
    assert.strictEqual(sale1.subtotal, 6.5);       // 2*1.00 + 4.50
    assert.strictEqual(sale1.tax, 0.16);            // 8% of 2.00 only (bread is tax-free)
    assert.strictEqual(sale1.total, 6.66);
    assert.strictEqual(sale1.change_due, 13.34);
    assert.match(sale1.receipt_no, /^INV-\d{6}$/);
    const after = (await call(`/products/barcode/${water.barcode}`, { token: cashier })).data;
    assert.strictEqual(after.stock, water.stock - 2);
  });

  await test('percent discount reduces tax proportionally', async () => {
    const chips = P('SNK-001'); // 2.50 taxable
    const r = await call('/sales', { method: 'POST', token: cashier, body: { items: [{ product_id: chips.id, quantity: 4 }], discount: { type: 'percent', value: 10 }, payment_method: 'card' } });
    assert.strictEqual(r.data.subtotal, 10);
    assert.strictEqual(r.data.discount, 1);
    assert.strictEqual(r.data.tax, 0.72);           // 9.00 * 8%
    assert.strictEqual(r.data.total, 9.72);
    assert.strictEqual(r.data.amount_tendered, 9.72);
  });

  await test('validation: empty cart, short tender, over-stock, bad discount', async () => {
    const lo = P('HOU-003'); // stock 3
    assert.strictEqual((await call('/sales', { method: 'POST', token: cashier, body: { items: [], payment_method: 'cash' } })).status, 400);
    assert.strictEqual((await call('/sales', { method: 'POST', token: cashier, body: { items: [{ product_id: lo.id, quantity: 1 }], payment_method: 'cash', amount_tendered: 1 } })).status, 400);
    const over = await call('/sales', { method: 'POST', token: cashier, body: { items: [{ product_id: lo.id, quantity: 99 }], payment_method: 'card' } });
    assert.strictEqual(over.status, 400); assert.match(over.data.error, /Not enough stock/);
    assert.strictEqual((await call('/sales', { method: 'POST', token: cashier, body: { items: [{ product_id: lo.id, quantity: 1 }], discount: { type: 'amount', value: 9999 }, payment_method: 'card' } })).status, 400);
    // failed sales must not change stock
    assert.strictEqual((await call(`/products/barcode/${lo.barcode}`, { token: cashier })).data.stock, 3);
  });

  await test('client cannot tamper with price', async () => {
    const water = P('BEV-001');
    const r = await call('/sales', { method: 'POST', token: cashier, body: { items: [{ product_id: water.id, quantity: 1, price: 0.01 }], payment_method: 'card' } });
    assert.strictEqual(r.data.subtotal, 1);
  });

  await test('cashier cannot refund / manage inventory / see users; sees only own sales', async () => {
    assert.strictEqual((await call(`/sales/${sale1.id}/refund`, { method: 'POST', token: cashier, body: {} })).status, 403);
    assert.strictEqual((await call('/products', { method: 'POST', token: cashier, body: { sku: 'X', name: 'X', price: 1 } })).status, 403);
    assert.strictEqual((await call('/users', { token: cashier })).status, 403);
    assert.strictEqual((await call('/reports/summary', { token: cashier })).status, 403);
    const mine = (await call('/sales', { token: cashier })).data;
    assert.ok(mine.every((s) => s.cashier_name === 'Front Cashier'));
  });

  await test('refund restores stock and cannot be repeated', async () => {
    const water = P('BEV-001');
    const before = (await call(`/products/barcode/${water.barcode}`, { token: manager })).data.stock;
    const r = await call(`/sales/${sale1.id}/refund`, { method: 'POST', token: manager, body: { reason: 'test' } });
    assert.strictEqual(r.status, 200); assert.strictEqual(r.data.status, 'refunded');
    const after = (await call(`/products/barcode/${water.barcode}`, { token: manager })).data.stock;
    assert.strictEqual(after, before + 2);
    assert.strictEqual((await call(`/sales/${sale1.id}/refund`, { method: 'POST', token: manager, body: {} })).status, 400);
  });

  await test('product CRUD, duplicate SKU, stock adjustment, archive-on-delete', async () => {
    const c = await call('/products', { method: 'POST', token: manager, body: { sku: 'T-1', barcode: '999', name: 'Test item', price: 5, cost: 2, stock: 10 } });
    assert.strictEqual(c.status, 201); assert.strictEqual(c.data.stock, 10);
    assert.strictEqual((await call('/products', { method: 'POST', token: manager, body: { sku: 'T-1', name: 'Dup', price: 1 } })).status, 400);
    const adj = await call(`/products/${c.data.id}/adjust-stock`, { method: 'POST', token: manager, body: { change: -4, reason: 'Damaged' } });
    assert.strictEqual(adj.data.stock, 6);
    assert.strictEqual((await call(`/products/${c.data.id}/adjust-stock`, { method: 'POST', token: manager, body: { change: -50 } })).status, 400);
    const upd = await call(`/products/${c.data.id}`, { method: 'PUT', token: manager, body: { price: 6.5 } });
    assert.strictEqual(upd.data.price, 6.5); assert.strictEqual(upd.data.name, 'Test item');
    // sell it, then delete → archived, not removed
    await call('/sales', { method: 'POST', token: cashier, body: { items: [{ product_id: c.data.id, quantity: 1 }], payment_method: 'card' } });
    const del = await call(`/products/${c.data.id}`, { method: 'DELETE', token: manager });
    assert.strictEqual(del.data.archived, true);
    const active = (await call('/products', { token: manager })).data;
    assert.ok(!active.some((p) => p.id === c.data.id));
  });

  await test('tax-inclusive pricing', async () => {
    await call('/settings', { method: 'PUT', token: admin, body: { tax_inclusive: '1', tax_rate: '10' } });
    const juice = P('BEV-003'); // 3.25 taxable
    const r = await call('/sales', { method: 'POST', token: cashier, body: { items: [{ product_id: juice.id, quantity: 2 }], payment_method: 'card' } });
    assert.strictEqual(r.data.total, 6.5);              // price already includes tax
    assert.strictEqual(r.data.tax, 0.59);               // 6.50 - 6.50/1.10
    await call('/settings', { method: 'PUT', token: admin, body: { tax_inclusive: '0', tax_rate: '8' } });
  });

  await test('reports summary and CSV export', async () => {
    const r = (await call('/reports/summary', { token: manager })).data;
    assert.ok(r.totals.sales_count >= 3);
    assert.strictEqual(r.refunds.count, 1);
    assert.ok(r.topProducts.length > 0 && r.byPayment.length > 0);
    const csv = await call('/reports/export/sales.csv', { token: manager });
    assert.strictEqual(csv.status, 200); assert.match(csv.data, /^receipt_no,/);
  });

  await test('users: create, login, protect last admin, disable', async () => {
    const c = await call('/users', { method: 'POST', token: admin, body: { username: 'sam', full_name: 'Sam', role: 'cashier', password: 'secret1' } });
    assert.strictEqual(c.status, 201);
    assert.ok(await login('sam', 'secret1'));
    assert.strictEqual((await call('/users', { method: 'POST', token: admin, body: { username: 'sam', full_name: 'Dup', role: 'cashier', password: 'secret1' } })).status, 400);
    const me = (await call('/auth/me', { token: admin })).data.user;
    assert.strictEqual((await call(`/users/${me.id}`, { method: 'PUT', token: admin, body: { role: 'cashier' } })).status, 400);
    await call(`/users/${c.data.id}`, { method: 'PUT', token: admin, body: { active: false } });
    assert.strictEqual((await call('/auth/login', { method: 'POST', body: { username: 'sam', password: 'secret1' } })).status, 401);
  });

  await test('change password', async () => {
    const t = await login('manager', 'manager123');
    assert.strictEqual((await call('/auth/change-password', { method: 'POST', token: t, body: { current_password: 'wrong', new_password: 'newpass1' } })).status, 400);
    assert.strictEqual((await call('/auth/change-password', { method: 'POST', token: t, body: { current_password: 'manager123', new_password: 'newpass1' } })).status, 200);
    assert.ok(await login('manager', 'newpass1'));
  });

  await test('concurrent last-unit sales: only one succeeds, stock never negative', async () => {
    const x = (await call('/products', { method: 'POST', token: admin, body: { sku: 'LAST', name: 'Last one', price: 1, stock: 1 } })).data;
    const rs = await Promise.all([1, 2, 3, 4].map(() => call('/sales', { method: 'POST', token: cashier, body: { items: [{ product_id: x.id, quantity: 1 }], payment_method: 'card' } })));
    assert.strictEqual(rs.filter((r) => r.status === 201).length, 1);
    assert.strictEqual((await call(`/products/barcode/LAST`, { token: admin })).data.stock, 0);
  });

  await test('admin switches: payment methods, discounts, cashier limits are enforced by the server', async () => {
    const item = P('SNK-002'); // chocolate bar
    const sell = (extra = {}) => call('/sales', { method: 'POST', token: cashier, body: { items: [{ product_id: item.id, quantity: 2 }], payment_method: 'card', ...extra } });
    // cashier discount cap
    await call('/settings', { method: 'PUT', token: admin, body: { cashier_max_discount: '10' } });
    assert.strictEqual((await sell({ discount: { type: 'percent', value: 25 } })).status, 400);
    assert.strictEqual((await sell({ discount: { type: 'percent', value: 10 } })).status, 201);
    // managers are not capped
    const m = await call('/sales', { method: 'POST', token: manager, body: { items: [{ product_id: item.id, quantity: 2 }], payment_method: 'card', discount: { type: 'percent', value: 50 } } });
    assert.strictEqual(m.status, 201);
    // cashiers blocked from discounts entirely
    await call('/settings', { method: 'PUT', token: admin, body: { cashier_discount: '0' } });
    assert.strictEqual((await sell({ discount: { type: 'percent', value: 1 } })).status, 400);
    // all discounts off
    await call('/settings', { method: 'PUT', token: admin, body: { cashier_discount: '1', cashier_max_discount: '100', feature_discounts: '0' } });
    assert.strictEqual((await call('/sales', { method: 'POST', token: manager, body: { items: [{ product_id: item.id, quantity: 1 }], payment_method: 'card', discount: { type: 'percent', value: 5 } } })).status, 400);
    await call('/settings', { method: 'PUT', token: admin, body: { feature_discounts: '1' } });
    // payment method off
    await call('/settings', { method: 'PUT', token: admin, body: { pay_ewallet: '0' } });
    assert.strictEqual((await sell({ payment_method: 'ewallet' })).status, 400);
    // cannot turn off every method
    const all = await call('/settings', { method: 'PUT', token: admin, body: { pay_cash: '0', pay_card: '0', pay_other: '0' } });
    assert.strictEqual(all.status, 400);
    assert.strictEqual((await sell({ payment_method: 'card' })).status, 201); // rolled back, card still works
    await call('/settings', { method: 'PUT', token: admin, body: { pay_ewallet: '1' } });
    // only admins can change settings
    assert.strictEqual((await call('/settings', { method: 'PUT', token: manager, body: { feature_scanner: '0' } })).status, 403);
  });

  await test('feature switches: customers off blocks the API, sales history off for cashiers', async () => {
    await call('/settings', { method: 'PUT', token: admin, body: { feature_customers: '0', cashier_history: '0' } });
    assert.strictEqual((await call('/customers', { token: cashier })).status, 403);
    assert.strictEqual((await call('/sales', { token: cashier })).status, 403);
    assert.strictEqual((await call('/sales', { token: manager })).status, 200); // managers unaffected
    const s = (await call('/settings', { token: cashier })).data;
    assert.strictEqual(s.feature_customers, '0');
    await call('/settings', { method: 'PUT', token: admin, body: { feature_customers: '1', cashier_history: '1' } });
    assert.strictEqual((await call('/customers', { token: cashier })).status, 200);
  });

  await test('hold sales: park, list from another user, delete, switch off', async () => {
    const item = P('SNK-003');
    const h = await call('/held', { method: 'POST', token: cashier, body: { label: 'Table 4', cart: [{ product_id: item.id, quantity: 3 }], discount: { type: 'percent', value: 5 }, customer: null } });
    assert.strictEqual(h.status, 201);
    const list = (await call('/held', { token: manager })).data;
    assert.ok(list.some((x) => x.label === 'Table 4' && x.data.cart[0].quantity === 3));
    assert.strictEqual((await call('/held', { method: 'POST', token: cashier, body: { cart: [] } })).status, 400);
    assert.strictEqual((await call(`/held/${h.data.id}`, { method: 'DELETE', token: manager })).status, 200);
    assert.strictEqual((await call(`/held/${h.data.id}`, { method: 'DELETE', token: manager })).status, 404);
    await call('/settings', { method: 'PUT', token: admin, body: { feature_hold: '0' } });
    assert.strictEqual((await call('/held', { token: cashier })).status, 403);
    await call('/settings', { method: 'PUT', token: admin, body: { feature_hold: '1' } });
  });

  await test('shifts: disabled by default, then required for sales, cash reconciliation', async () => {
    assert.strictEqual((await call('/shifts/current', { token: cashier })).status, 403);
    await call('/settings', { method: 'PUT', token: admin, body: { feature_shifts: '1' } });
    const item = P('SNK-002');
    const sellCash = () => call('/sales', { method: 'POST', token: cashier, body: { items: [{ product_id: item.id, quantity: 1 }], payment_method: 'cash', amount_tendered: 50 } });
    const blocked = await sellCash();
    assert.strictEqual(blocked.status, 400); assert.match(blocked.data.error, /Open your shift/);
    assert.strictEqual((await call('/shifts/open', { method: 'POST', token: cashier, body: { opening_cash: -5 } })).status, 400);
    const o = await call('/shifts/open', { method: 'POST', token: cashier, body: { opening_cash: 100 } });
    assert.strictEqual(o.status, 201);
    assert.strictEqual((await call('/shifts/open', { method: 'POST', token: cashier, body: { opening_cash: 1 } })).status, 400);
    const sale = await sellCash(); assert.strictEqual(sale.status, 201);
    const cur = (await call('/shifts/current', { token: cashier })).data;
    assert.strictEqual(cur.sales_count, 1);
    assert.strictEqual(cur.cash_sales, sale.data.total);
    assert.strictEqual(cur.expected_cash, Math.round((100 + sale.data.total) * 100) / 100);
    const closed = await call('/shifts/close', { method: 'POST', token: cashier, body: { counted_cash: cur.expected_cash - 2, note: 'short' } });
    assert.strictEqual(closed.status, 200);
    assert.strictEqual(closed.data.difference, -2);
    assert.ok(closed.data.closed_at);
    assert.strictEqual((await call('/shifts/current', { token: cashier })).data, null);
    assert.strictEqual((await call('/shifts', { token: cashier })).status, 403);
    assert.ok((await call('/shifts', { token: manager })).data.some((x) => x.id === o.data.id && x.difference === -2));
    await call('/settings', { method: 'PUT', token: admin, body: { feature_shifts: '0' } });
  });

  await test('theft / damage / loss adjustments: note required, correct sign, logged by type', async () => {
    const c = await call('/products', { method: 'POST', token: manager, body: { sku: 'SH-1', name: 'Shrink item', price: 10, cost: 4, stock: 20 } });
    const id = c.data.id, adj = (body) => call(`/products/${id}/adjust-stock`, { method: 'POST', token: manager, body });
    assert.strictEqual((await adj({ type: 'theft', quantity: 2 })).status, 400);                 // note is required
    const th = await adj({ type: 'theft', quantity: 2, note: 'shoplifting on camera' });
    assert.strictEqual(th.status, 200); assert.strictEqual(th.data.stock, 18);
    assert.strictEqual((await adj({ type: 'damage', change: -3, note: 'dropped' })).data.stock, 15);
    assert.strictEqual((await adj({ type: 'loss', quantity: 1, note: 'missing at count' })).data.stock, 14);
    assert.strictEqual((await adj({ type: 'received', quantity: 6 })).data.stock, 20);
    assert.strictEqual((await adj({ type: 'received', change: -1 })).status, 400);               // wrong direction
    assert.strictEqual((await adj({ type: 'theft', change: 5, note: 'x' })).status, 400);        // wrong direction
    assert.strictEqual((await adj({ type: 'bogus', change: 1 })).status, 400);
    assert.strictEqual((await adj({ type: 'theft', quantity: 99, note: 'x' })).status, 400);     // cannot go below zero
    assert.strictEqual((await adj({ type: 'count_correction', change: -1, note: 'recount' })).data.stock, 19);
    assert.strictEqual((await call(`/products/${id}/adjust-stock`, { method: 'POST', token: cashier, body: { type: 'theft', quantity: 1, note: 'x' } })).status, 403);

    const mv = (await call(`/stock-movements?product_id=${id}`, { token: manager })).data;
    const theft = mv.find((m) => m.type === 'theft');
    assert.strictEqual(theft.change, -2); assert.strictEqual(theft.note, 'shoplifting on camera'); assert.strictEqual(theft.value, 8); // 2 x cost 4
    const shr = (await call('/stock-movements?type=shrinkage&limit=1000', { token: manager })).data;
    assert.ok(shr.length >= 3 && shr.every((m) => ['theft', 'damage', 'loss'].includes(m.type)));
    assert.strictEqual((await call('/stock-movements?type=sale', { token: manager })).data.every((m) => m.type === 'sale'), true);
  });

  await test('inventory report: opening + in - out = closing, shrinkage valued at cost, CSV export', async () => {
    const c = await call('/products', { method: 'POST', token: manager, body: { sku: 'RP-1', name: 'Report item', price: 10, cost: 3, stock: 50 } });
    const id = c.data.id, adj = (body) => call(`/products/${id}/adjust-stock`, { method: 'POST', token: manager, body });
    await call('/sales', { method: 'POST', token: cashier, body: { items: [{ product_id: id, quantity: 5 }], payment_method: 'card' } });
    await adj({ type: 'theft', quantity: 2, note: 'a' }); await adj({ type: 'damage', quantity: 3, note: 'b' }); await adj({ type: 'loss', quantity: 1, note: 'c' });
    await adj({ type: 'received', quantity: 10 }); await adj({ type: 'count_correction', change: 2, note: 'found 2' });
    const d = new Date(), pad = (n) => String(n).padStart(2, '0'), day = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const r = (await call(`/reports/inventory?from=${day}&to=${day}`, { token: manager })).data;
    const row = r.rows.find((x) => x.sku === 'RP-1');
    assert.strictEqual(row.opening, 0);                                // created today: nothing before the period
    assert.strictEqual(row.received, 60);                              // 50 opening stock + 10 received
    assert.strictEqual(row.sold, 5); assert.strictEqual(row.theft, 2); assert.strictEqual(row.damage, 3); assert.strictEqual(row.loss, 1);
    assert.strictEqual(row.adjusted, 2);
    assert.strictEqual(row.closing, 50 + 10 - 5 - 2 - 3 - 1 + 2);
    assert.strictEqual(row.opening + row.received + row.returned - row.sold - row.theft - row.damage - row.loss + row.adjusted, row.closing);
    assert.strictEqual(row.shrink_value, 18);                          // (2+3+1) x cost 3
    const live = (await call(`/products/barcode/RP-1`, { token: manager })).data;
    assert.strictEqual(row.closing, live.stock);
    assert.strictEqual(r.totals.closing, r.rows.reduce((s, x) => s + x.closing, 0));
    // a period in the past sees none of today's movement; stock is worked back to what it was then
    const past = (await call('/reports/inventory?from=2000-01-01&to=2000-01-31', { token: manager })).data;
    assert.ok(!past.rows.some((x) => x.sku === 'RP-1') || past.rows.find((x) => x.sku === 'RP-1').closing === 0);
    assert.strictEqual((await call('/reports/inventory', { token: cashier })).status, 403);
    const csv = await call(`/reports/export/inventory-movement.csv?from=${day}&to=${day}`, { token: manager });
    assert.strictEqual(csv.status, 200); assert.match(csv.data, /^sku,name,category,opening,received/); assert.match(csv.data, /RP-1,Report item/);
  });

  await test('receipt details: TIN, tax status, extra text boxes, invoice numbering, customer TIN', async () => {
    const put = (body, token = admin) => call('/settings', { method: 'PUT', token, body });
    const r = await put({ store_tin: '123-456-789-000', tax_status: 'vat', store_legal_name: 'My Store Trading Inc.', permit_no: 'PTU-001', machine_id: 'POS-7',
      receipt_title: 'SALES INVOICE', receipt_header_extra: 'Branch: Main\nTel 123', receipt_footer_extra: 'THIS SERVES AS YOUR SALES INVOICE', receipt_prefix: 'SI-', receipt_digits: '8' });
    assert.strictEqual(r.status, 200, JSON.stringify(r.data));
    assert.strictEqual(r.data.store_tin, '123-456-789-000'); assert.strictEqual(r.data.receipt_header_extra, 'Branch: Main\nTel 123');
    assert.strictEqual((await call('/settings', { token: cashier })).data.tax_status, 'vat');        // cashier's register needs these to print
    assert.strictEqual((await put({ store_tin: 'x' }, manager)).status, 403);                         // admin only
    assert.strictEqual((await put({ tax_status: 'weird' })).status, 400);
    assert.strictEqual((await put({ receipt_prefix: 'bad prefix!' })).status, 400);
    assert.strictEqual((await put({ receipt_digits: '0' })).status, 400);
    const cust = (await call('/customers', { method: 'POST', token: cashier, body: { name: 'Acme Corp', tin: '999-888-777-000', address: '1 Business Rd' } })).data;
    assert.strictEqual(cust.tin, '999-888-777-000');
    const water = (await call('/products', { token: admin })).data.find((p) => p.sku === 'BEV-002');
    const next = Number((await call('/settings', { token: admin })).data.next_invoice_no);
    const sale = (await call('/sales', { method: 'POST', token: cashier, body: { items: [{ product_id: water.id, quantity: 1 }], payment_method: 'card', customer_id: cust.id } })).data;
    assert.strictEqual(sale.receipt_no, 'SI-' + String(next).padStart(8, '0'));
    assert.strictEqual(sale.customer_tin, '999-888-777-000'); assert.strictEqual(sale.customer_address, '1 Business Rd');
    assert.strictEqual((await call('/settings', { token: admin })).data.next_invoice_no, String(next + 1));
    // the next number may be raised but never lowered once sales exist
    assert.strictEqual((await put({ next_invoice_no: '5000' })).data.next_invoice_no, '5000');
    assert.strictEqual((await put({ next_invoice_no: '10' })).status, 400);
    const s2 = (await call('/sales', { method: 'POST', token: cashier, body: { items: [{ product_id: water.id, quantity: 1 }], payment_method: 'card' } })).data;
    assert.strictEqual(s2.receipt_no, 'SI-00005000');
    await put({ receipt_prefix: 'INV-', receipt_digits: '6', tax_status: '', next_invoice_no: '5001' });
  });

  await test('backup download is admin-only and is a valid SQLite file', async () => {
    assert.strictEqual((await fetch(base + '/admin/backup', { headers: { Authorization: 'Bearer ' + manager } })).status, 403);
    const r = await fetch(base + '/admin/backup', { headers: { Authorization: 'Bearer ' + admin } });
    assert.strictEqual(r.status, 200);
    const buf = Buffer.from(await r.arrayBuffer());
    assert.strictEqual(buf.slice(0, 15).toString(), 'SQLite format 3');
  });

  await test('admin controls which menu tabs each account sees', async () => {
    const me = async (tok) => (await call('/auth/me', { token: tok })).data.user.menu;
    const put = (b) => call('/settings', { method: 'PUT', token: admin, body: b });
    // defaults: cashier sees register, sales, customers, shift, settings only
    assert.deepStrictEqual(await me(cashier), ['register', 'sales', 'customers', 'shift', 'settings']);
    assert.strictEqual((await me(admin)).length, 10);
    // role default changed by the admin
    assert.strictEqual((await put({ menu_cashier: ['register', 'settings'] })).status, 200);
    assert.deepStrictEqual(await me(cashier), ['register', 'settings']);
    // hidden Sales tab is also blocked on the server for that cashier
    assert.strictEqual((await call('/sales', { token: cashier })).status, 403);
    // at least one tab required; non-admin cannot change it
    assert.strictEqual((await put({ menu_cashier: [] })).status, 400);
    assert.strictEqual((await call('/settings', { method: 'PUT', token: cashier, body: { menu_cashier: ['register'] } })).status, 403);
    // a cashier can never be given a manager-only tab
    await put({ menu_cashier: ['register', 'reports', 'users'] });
    assert.deepStrictEqual(await me(cashier), ['register']);
    // per-user override beats the role default; null goes back to it
    const cu = (await call('/users', { token: admin })).data.find((u) => u.username === 'cashier');
    const r = await call(`/users/${cu.id}`, { method: 'PUT', token: admin, body: { menu: ['register', 'sales', 'settings'] } });
    assert.strictEqual(r.status, 200, JSON.stringify(r.data));
    assert.deepStrictEqual(await me(cashier), ['register', 'sales', 'settings']);
    await call(`/users/${cu.id}`, { method: 'PUT', token: admin, body: { menu: null } });
    assert.deepStrictEqual(await me(cashier), ['register']);
    await put({ menu_cashier: ['register', 'sales', 'customers', 'shift', 'settings'] });
    assert.strictEqual((await call('/sales', { token: cashier })).status, 200);
  });

  await test('custom role name ("Other") keeps permissions of its base role', async () => {
    const r = await call('/users', { method: 'POST', token: admin, body: { username: 'sup1', full_name: 'Sam Supervisor', role: 'manager', role_title: 'Supervisor', password: 'secret1' } });
    assert.strictEqual(r.status, 201, JSON.stringify(r.data));
    assert.strictEqual(r.data.role_title, 'Supervisor');
    const tok = await login('sup1', 'secret1');
    const me = (await call('/auth/me', { token: tok })).data.user;
    assert.strictEqual(me.role_title, 'Supervisor'); assert.strictEqual(me.role, 'manager');
    assert.strictEqual((await call('/reports/summary', { token: tok })).status, 200);
    assert.strictEqual((await call('/users', { token: tok })).status, 403);
    const back = await call(`/users/${r.data.id}`, { method: 'PUT', token: admin, body: { role_title: '' } });
    assert.strictEqual(back.data.role_title, null);
  });

  await test('custom abilities: a cashier-level user can be given only the extras chosen', async () => {
    const mk = await call('/users', { method: 'POST', token: admin, body: { username: 'clerk1', full_name: 'Stock Clerk', role: 'cashier', role_title: 'Stock clerk', perms: ['products', 'bogus'], password: 'secret1' } });
    assert.strictEqual(mk.status, 201, JSON.stringify(mk.data));
    assert.deepStrictEqual(mk.data.perms, ['products']);
    const tok = await login('clerk1', 'secret1');
    const me = (await call('/auth/me', { token: tok })).data.user;
    assert.ok(me.menu.includes('inventory') && !me.menu.includes('reports') && !me.menu.includes('users'), me.menu.join());
    const prod = (await call('/products', { token: tok })).data[0];
    assert.strictEqual((await call(`/products/${prod.id}/adjust-stock`, { method: 'POST', token: tok, body: { type: 'received', quantity: 1 } })).status, 200);
    assert.strictEqual((await call('/reports/summary', { token: tok })).status, 403);   // not granted
    assert.strictEqual((await call('/sales/1/refund', { method: 'POST', token: tok, body: {} })).status, 403); // not granted
    assert.strictEqual((await call('/users', { token: tok })).status, 403);
    // switching the person to manager clears the extras
    const r = await call(`/users/${mk.data.id}`, { method: 'PUT', token: admin, body: { role: 'manager' } });
    assert.deepStrictEqual(r.data.perms, []);
  });

  await test('store logo: admin-only, images only, shown on the sign-in screen, removable', async () => {
    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const put = (t, b) => call('/settings', { method: 'PUT', token: t, body: b });
    assert.strictEqual((await put(cashier, { store_logo: png })).status, 403);
    assert.strictEqual((await put(admin, { store_logo: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=' })).status, 400);
    assert.strictEqual((await put(admin, { store_logo: 'javascript:alert(1)' })).status, 400);
    assert.strictEqual((await put(admin, { store_logo: png })).data.store_logo, png);
    assert.strictEqual((await call('/branding')).data.store_logo, png);          // no login needed
    assert.strictEqual((await put(admin, { store_name: 'Renamed' })).data.store_logo, png); // other saves keep it
    assert.strictEqual((await put(admin, { store_logo: '' })).data.store_logo, '');
    await put(admin, { store_name: 'My Store' });
  });

  await test('archive / restore: archived list, hidden from register, restorable', async () => {
    const pr = (await call('/products', { token: admin })).data[0];
    assert.strictEqual((await call(`/products/${pr.id}`, { method: 'PUT', token: admin, body: { active: false } })).data.active, 0);
    const only = (await call('/products?active=archived', { token: admin })).data;
    assert.ok(only.some((x) => x.id === pr.id) && only.every((x) => !x.active));
    assert.ok(!(await call('/products', { token: admin })).data.some((x) => x.id === pr.id));
    assert.ok((await call('/products?active=all', { token: admin })).data.some((x) => x.id === pr.id));
    assert.strictEqual((await call('/sales', { method: 'POST', token: cashier, body: { items: [{ product_id: pr.id, quantity: 1 }], payment_method: 'card' } })).status, 400); // can't sell archived
    assert.strictEqual((await call(`/products/${pr.id}`, { method: 'PUT', token: admin, body: { active: true } })).data.active, 1);
    assert.ok(!(await call('/products?active=archived', { token: admin })).data.some((x) => x.id === pr.id));
  });

  await test('serial numbers: manual per unit, automatic, no duplicates, refund frees them, searchable', async () => {
    const list = (await call('/products', { token: admin })).data;
    const a = list.find((x) => x.sku === 'GRO-003'), b = list.find((x) => x.sku === 'GRO-004');
    const set = async (id, mode) => (await call(`/products/${id}`, { method: 'PUT', token: admin, body: { serial_mode: mode } })).data;
    assert.strictEqual((await set(a.id, 'manual')).serial_mode, 'manual');
    assert.strictEqual((await set(b.id, 'auto')).serial_mode, 'auto');
    assert.strictEqual((await call(`/products/${a.id}`, { method: 'PUT', token: admin, body: { serial_mode: 'bogus' } })).status, 400);
    const sell = (items) => call('/sales', { method: 'POST', token: cashier, body: { items, payment_method: 'card' } });
    // manual: one serial per unit is required
    assert.strictEqual((await sell([{ product_id: a.id, quantity: 2, serials: ['X1'] }])).status, 400);
    assert.strictEqual((await sell([{ product_id: a.id, quantity: 2, serials: ['X1', 'x1'] }])).status, 400); // same twice (case-insensitive)
    const s1 = await sell([{ product_id: a.id, quantity: 2, serials: ['X1', 'X2'] }, { product_id: b.id, quantity: 3 }]);
    assert.strictEqual(s1.status, 201, JSON.stringify(s1.data));
    const ia = s1.data.items.find((i) => i.sku === 'GRO-003'), ib = s1.data.items.find((i) => i.sku === 'GRO-004');
    assert.deepStrictEqual(ia.serials, ['X1', 'X2']);
    assert.strictEqual(ib.serials.length, 3);
    assert.match(ib.serials[0], /^SN-\d{8}$/);
    assert.strictEqual(new Set(ib.serials).size, 3);
    // a sold serial cannot be sold again, and the check endpoint says so
    assert.strictEqual((await sell([{ product_id: a.id, quantity: 1, serials: ['x2'] }])).status, 400);
    assert.strictEqual((await call(`/serials/check?product_id=${a.id}&serial=X2`, { token: cashier })).data.in_use, true);
    // typed serials are ignored for automatic products; counters keep going up
    const s2 = await sell([{ product_id: b.id, quantity: 1, serials: ['MINE'] }]);
    assert.match(s2.data.items[0].serials[0], /^SN-\d{8}$/);
    assert.ok(s2.data.items[0].serials[0] > ib.serials[2]);
    // search by serial finds the sale
    const found = (await call('/sales?q=X2', { token: admin })).data;
    assert.ok(found.some((x) => x.id === s1.data.id));
    // refund frees the serial for resale
    assert.strictEqual((await call(`/sales/${s1.data.id}/refund`, { method: 'POST', token: admin, body: {} })).status, 200);
    assert.strictEqual((await call(`/serials/check?product_id=${a.id}&serial=X2`, { token: cashier })).data.in_use, false);
    assert.strictEqual((await sell([{ product_id: a.id, quantity: 1, serials: ['X2'] }])).status, 201);
    // prefix setting
    assert.strictEqual((await call('/settings', { method: 'PUT', token: admin, body: { serial_prefix: 'AB-' } })).data.serial_prefix, 'AB-');
    assert.strictEqual((await call('/settings', { method: 'PUT', token: admin, body: { serial_prefix: 'a b' } })).status, 400);
    assert.match((await sell([{ product_id: b.id, quantity: 1 }])).data.items[0].serials[0], /^AB-\d{8}$/);
    await call('/settings', { method: 'PUT', token: admin, body: { serial_prefix: 'SN-' } });
    await set(a.id, ''); await set(b.id, '');
  });

  await test('stock requests: managers ask, only an admin approves, approved requests move the stock', async () => {
    const put = (b) => call('/settings', { method: 'PUT', token: admin, body: b });
    await put({ stock_approval: '1' });
    const pr = (await call('/products', { method: 'POST', token: admin, body: { sku: 'REQ-1', name: 'Request item', price: 5, cost: 2, stock: 10 } })).data;
    const stock = async () => (await call('/products?q=REQ-1', { token: admin })).data[0].stock;
    // manager: becomes a pending request, stock does not move
    const r1 = await call(`/products/${pr.id}/adjust-stock`, { method: 'POST', token: manager, body: { type: 'theft', quantity: 3, note: 'seen on camera' } });
    assert.strictEqual(r1.status, 202); assert.strictEqual(r1.data.pending, true);
    assert.match(r1.data.request.req_no, /^SR-\d{6}$/); assert.strictEqual(r1.data.request.change, -3);
    assert.strictEqual(await stock(), 10);
    // checks still apply when asking
    assert.strictEqual((await call(`/products/${pr.id}/adjust-stock`, { method: 'POST', token: manager, body: { type: 'theft', quantity: 3 } })).status, 400);
    assert.strictEqual((await call(`/products/${pr.id}/adjust-stock`, { method: 'POST', token: manager, body: { type: 'loss', quantity: 99, note: 'x' } })).status, 400);
    // who can see / decide
    assert.strictEqual((await call('/stock-requests?status=pending', { token: manager })).data.length, 1);
    assert.strictEqual((await call(`/stock-requests/${r1.data.request.id}/approve`, { method: 'POST', token: manager, body: {} })).status, 403);
    assert.strictEqual((await call('/stock-requests', { token: cashier })).status, 403);
    // reject needs a reason
    const r2 = (await call(`/products/${pr.id}/adjust-stock`, { method: 'POST', token: manager, body: { type: 'damage', quantity: 1, note: 'dropped' } })).data.request;
    assert.strictEqual((await call(`/stock-requests/${r2.id}/reject`, { method: 'POST', token: admin, body: {} })).status, 400);
    assert.strictEqual((await call(`/stock-requests/${r2.id}/reject`, { method: 'POST', token: admin, body: { note: 'not damaged, I checked' } })).data.status, 'rejected');
    assert.strictEqual(await stock(), 10);
    // approve: admin may correct the quantity; the movement is logged against the requester with the request number as reference
    const ok = await call(`/stock-requests/${r1.data.request.id}/approve`, { method: 'POST', token: admin, body: { change: -2, note: 'only 2 confirmed' } });
    assert.strictEqual(ok.status, 200, JSON.stringify(ok.data));
    assert.strictEqual(ok.data.status, 'approved'); assert.strictEqual(ok.data.change, -2); assert.strictEqual(ok.data.decided_by_name, 'Administrator');
    assert.strictEqual(await stock(), 8);
    assert.strictEqual((await call(`/stock-requests/${r1.data.request.id}/approve`, { method: 'POST', token: admin, body: {} })).status, 400); // only once
    const led = (await call(`/products/${pr.id}/ledger`, { token: admin })).data;
    const mv = led.rows.find((x) => x.ref === ok.data.req_no);
    assert.ok(mv && mv.type === 'theft' && mv.out === 2 && mv.user_name === 'Store Manager', JSON.stringify(mv));
    // requester can withdraw; admin's own changes are immediate
    const r3 = (await call(`/products/${pr.id}/adjust-stock`, { method: 'POST', token: manager, body: { type: 'received', quantity: 5 } })).data.request;
    assert.strictEqual((await call(`/stock-requests/${r3.id}/cancel`, { method: 'POST', token: manager })).data.status, 'cancelled');
    assert.strictEqual((await call(`/products/${pr.id}/adjust-stock`, { method: 'POST', token: admin, body: { type: 'received', quantity: 5 } })).status, 200);
    assert.strictEqual(await stock(), 13);
    // approval switched off: managers change stock directly again
    await put({ stock_approval: '0' });
    assert.strictEqual((await call(`/products/${pr.id}/adjust-stock`, { method: 'POST', token: manager, body: { type: 'received', quantity: 1 } })).status, 200);
  });

  await test('product ledger: every IN and OUT with a running balance, missing totals', async () => {
    const pr = (await call('/products', { method: 'POST', token: admin, body: { sku: 'LED-1', name: 'Ledger item', price: 9, cost: 4, stock: 10 } })).data;
    const adj = (b) => call(`/products/${pr.id}/adjust-stock`, { method: 'POST', token: admin, body: b });
    await adj({ type: 'received', quantity: 5 });                         // 15
    await adj({ type: 'theft', quantity: 2, note: 'x' });                 // 13
    await adj({ type: 'damage', quantity: 1, note: 'y' });                // 12
    await call('/sales', { method: 'POST', token: cashier, body: { items: [{ product_id: pr.id, quantity: 3 }], payment_method: 'card' } }); // 9
    const l = (await call(`/products/${pr.id}/ledger`, { token: manager })).data;
    assert.strictEqual(l.opening, 0); assert.strictEqual(l.in_total, 15); assert.strictEqual(l.out_total, 6); assert.strictEqual(l.closing, 9);
    assert.deepStrictEqual(l.rows.map((r) => r.balance), [10, 15, 13, 12, 9]);
    assert.strictEqual(l.missing_qty, 3); assert.strictEqual(l.missing_value, 12);
    assert.strictEqual(l.opening + l.in_total - l.out_total, l.closing);
    // a date range starts from the balance carried in
    const future = (await call(`/products/${pr.id}/ledger?from=2999-01-01`, { token: manager })).data;
    assert.strictEqual(future.rows.length, 0); assert.strictEqual(future.opening, 9); assert.strictEqual(future.closing, 9);
    assert.strictEqual((await call(`/products/${pr.id}/ledger`, { token: cashier })).status, 403);
    // the movement report now has total IN / OUT columns that add up
    const day = new Date().toISOString().slice(0, 10);
    const rep = (await call(`/reports/inventory?from=${day}&to=${day}`, { token: admin })).data;
    const row = rep.rows.find((x) => x.sku === 'LED-1');
    assert.strictEqual(row.in_total, 15); assert.strictEqual(row.out_total, 6);
    assert.strictEqual(row.opening + row.in_total - row.out_total, row.closing);
  });

  await test('purchase orders: raise, admin approves, order, receive in parts, IN lines in the ledger', async () => {
    const put = (b) => call('/settings', { method: 'PUT', token: admin, body: b });
    await put({ po_approval: '1' });
    const sup = await call('/suppliers', { method: 'POST', token: manager, body: { name: 'Acme Trading', phone: '555' } });
    assert.strictEqual(sup.status, 201);
    assert.strictEqual((await call('/suppliers', { method: 'POST', token: manager, body: { name: 'Acme Trading' } })).status, 400);
    assert.strictEqual((await call('/suppliers', { token: cashier })).status, 403);
    const pr = (await call('/products', { method: 'POST', token: admin, body: { sku: 'PO-1', name: 'PO item', price: 20, cost: 5, stock: 0 } })).data;
    const pr2 = (await call('/products', { method: 'POST', token: admin, body: { sku: 'PO-2', name: 'PO item two', price: 30, cost: 8, stock: 4 } })).data;
    const body = { supplier_id: sup.data.id, expected_date: '2999-01-31', notes: 'urgent', items: [{ product_id: pr.id, qty: 10, unit_cost: 6.5 }, { product_id: pr2.id, qty: 4, unit_cost: 9 }], action: 'submit' };
    assert.strictEqual((await call('/purchase-orders', { method: 'POST', token: manager, body: { ...body, items: [] } })).status, 400);
    assert.strictEqual((await call('/purchase-orders', { method: 'POST', token: manager, body: { ...body, supplier_id: null } })).status, 400);
    const c = await call('/purchase-orders', { method: 'POST', token: manager, body });
    assert.strictEqual(c.status, 201, JSON.stringify(c.data));
    const po = c.data;
    assert.match(po.po_no, /^PO-\d{6}$/); assert.strictEqual(po.status, 'pending'); assert.strictEqual(po.total, 101); // 65 + 36
    // a manager cannot approve their own PO, nor receive before approval; an admin can approve
    assert.strictEqual((await call(`/purchase-orders/${po.id}/approve`, { method: 'POST', token: manager, body: {} })).status, 403);
    assert.strictEqual((await call(`/purchase-orders/${po.id}/receive`, { method: 'POST', token: manager, body: { lines: [{ item_id: po.items[0].id, qty: 1 }] } })).status, 400);
    assert.strictEqual((await call(`/purchase-orders/${po.id}`, { method: 'PUT', token: manager, body })).status, 403); // pending: only an admin edits
    const ap = await call(`/purchase-orders/${po.id}/approve`, { method: 'POST', token: admin, body: { note: 'ok' } });
    assert.strictEqual(ap.data.status, 'approved'); assert.strictEqual(ap.data.approved_by_name, 'Administrator');
    assert.strictEqual((await call(`/purchase-orders/${po.id}/order`, { method: 'POST', token: manager, body: {} })).data.status, 'ordered');
    // receive part of it: stock goes up, cost is updated, status becomes partial
    const [i1, i2] = po.items;
    assert.strictEqual((await call(`/purchase-orders/${po.id}/receive`, { method: 'POST', token: manager, body: { lines: [{ item_id: i1.id, qty: 11 }] } })).status, 400); // more than ordered
    const r1 = await call(`/purchase-orders/${po.id}/receive`, { method: 'POST', token: manager, body: { lines: [{ item_id: i1.id, qty: 6 }], note: 'first truck' } });
    assert.strictEqual(r1.status, 200, JSON.stringify(r1.data)); assert.strictEqual(r1.data.status, 'partial');
    assert.strictEqual(r1.data.items[0].remaining, 4);
    let p1 = (await call('/products?q=PO-1', { token: admin })).data[0];
    assert.strictEqual(p1.stock, 6); assert.strictEqual(p1.cost, 6.5);
    // admin edits a partly received PO: cannot go below what already arrived
    assert.strictEqual((await call(`/purchase-orders/${po.id}`, { method: 'PUT', token: admin, body: { ...body, items: [{ product_id: pr.id, qty: 5, unit_cost: 6.5 }, { product_id: pr2.id, qty: 4, unit_cost: 9 }] } })).status, 400);
    // the rest arrives
    const r2 = await call(`/purchase-orders/${po.id}/receive`, { method: 'POST', token: manager, body: { lines: [{ item_id: i1.id, qty: 4 }, { item_id: i2.id, qty: 4 }], update_cost: false } });
    assert.strictEqual(r2.data.status, 'received'); assert.ok(r2.data.received_at);
    p1 = (await call('/products?q=PO-1', { token: admin })).data[0];
    assert.strictEqual(p1.stock, 10);
    assert.strictEqual((await call('/products?q=PO-2', { token: admin })).data[0].cost, 8);   // cost left alone
    assert.strictEqual((await call(`/purchase-orders/${po.id}/receive`, { method: 'POST', token: manager, body: { lines: [{ item_id: i1.id, qty: 1 }] } })).status, 400);
    // the product ledger shows the deliveries as IN lines referencing the PO
    const led = (await call(`/products/${pr.id}/ledger`, { token: admin })).data;
    const ins = led.rows.filter((r) => r.ref === po.po_no);
    assert.deepStrictEqual(ins.map((r) => r.in), [6, 4]); assert.ok(ins.every((r) => r.type === 'received'));
    // activity log
    assert.deepStrictEqual(r2.data.events.map((e) => e.action), ['created', 'submitted', 'approved', 'ordered', 'partly received', 'received']);
    // finished POs cannot be cancelled or deleted
    assert.strictEqual((await call(`/purchase-orders/${po.id}/cancel`, { method: 'POST', token: admin, body: {} })).status, 400);
    assert.strictEqual((await call(`/purchase-orders/${po.id}`, { method: 'DELETE', token: admin })).status, 403);
  });

  await test('purchase orders: drafts, rejection, cancel, close short, approval switched off, summary badge', async () => {
    const sup = (await call('/suppliers', { token: admin })).data[0];
    const pr = (await call('/products?q=PO-1', { token: admin })).data[0];
    const body = (action) => ({ supplier_id: sup.id, items: [{ product_id: pr.id, qty: 5, unit_cost: 7 }], action });
    // draft: owner edits and deletes it
    const d = (await call('/purchase-orders', { method: 'POST', token: manager, body: body('draft') })).data;
    assert.strictEqual(d.status, 'draft');
    assert.strictEqual((await call(`/purchase-orders/${d.id}`, { method: 'PUT', token: manager, body: { ...body('draft'), notes: 'edited', items: [{ product_id: pr.id, qty: 8, unit_cost: 7 }] } })).data.total, 56);
    assert.strictEqual((await call(`/purchase-orders/${d.id}`, { method: 'DELETE', token: manager })).status, 200);
    // reject needs a reason, and the requester sees the reason
    const a = (await call('/purchase-orders', { method: 'POST', token: manager, body: body('submit') })).data;
    assert.strictEqual((await call('/purchasing/summary', { token: admin })).data.pending_pos >= 1, true);
    assert.strictEqual((await call(`/purchase-orders/${a.id}/reject`, { method: 'POST', token: admin, body: {} })).status, 400);
    const rj = (await call(`/purchase-orders/${a.id}/reject`, { method: 'POST', token: admin, body: { note: 'too expensive' } })).data;
    assert.strictEqual(rj.status, 'rejected'); assert.strictEqual(rj.decision_note, 'too expensive');
    assert.strictEqual((await call(`/purchase-orders/${a.id}/approve`, { method: 'POST', token: admin, body: {} })).status, 400);
    // an admin can create and approve in one go, then close a partly received order short
    const b = (await call('/purchase-orders', { method: 'POST', token: admin, body: body('approve') })).data;
    assert.strictEqual(b.status, 'approved');
    await call(`/purchase-orders/${b.id}/receive`, { method: 'POST', token: admin, body: { lines: [{ item_id: b.items[0].id, qty: 2 }] } });
    assert.strictEqual((await call(`/purchase-orders/${b.id}/close`, { method: 'POST', token: manager, body: {} })).status, 403);
    assert.strictEqual((await call(`/purchase-orders/${b.id}/close`, { method: 'POST', token: admin, body: { note: 'supplier short' } })).data.status, 'received');
    // admin cancels an approved PO; the stock is untouched
    const c = (await call('/purchase-orders', { method: 'POST', token: admin, body: body('approve') })).data;
    assert.strictEqual((await call(`/purchase-orders/${c.id}/cancel`, { method: 'POST', token: manager, body: {} })).status, 403);
    assert.strictEqual((await call(`/purchase-orders/${c.id}/cancel`, { method: 'POST', token: admin, body: { note: 'changed mind' } })).data.status, 'cancelled');
    assert.strictEqual((await call(`/purchase-orders/${c.id}`, { method: 'DELETE', token: admin })).status, 200);
    // with approval switched off a manager's submission is approved at once
    await call('/settings', { method: 'PUT', token: admin, body: { po_approval: '0' } });
    const auto = (await call('/purchase-orders', { method: 'POST', token: manager, body: body('submit') })).data;
    assert.strictEqual(auto.status, 'approved');
    await call('/settings', { method: 'PUT', token: admin, body: { po_approval: '1' } });
    // list filters
    assert.ok((await call('/purchase-orders?status=rejected', { token: admin })).data.every((x) => x.status === 'rejected'));
    assert.ok((await call('/purchase-orders?open=1', { token: admin })).data.every((x) => ['approved', 'ordered', 'partial'].includes(x.status)));
    assert.strictEqual((await call('/purchase-orders', { token: cashier })).status, 403);
  });

  server.close();
  console.log(`\n${passed} tests passed${process.exitCode ? ' (with failures)' : ''}\n`);
  fs.rmSync(dir, { recursive: true, force: true });
  process.exit(process.exitCode || 0);
})();
