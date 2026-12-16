// Purchasing: suppliers, purchase orders (PO) and stock requests.
//
//  Stock requests  - a manager asks to change stock (received, theft, damage, loss, count...). An admin approves or rejects it;
//                    only an approved request touches the stock. Admins' own changes apply immediately.
//  Purchase orders - draft -> awaiting approval -> approved -> ordered -> partly received -> received
//                    (or rejected / cancelled). Receiving goods adds stock and writes an "IN" line in the product ledger.
//  The admin can approve, reject, edit, cancel, receive, close short and delete; managers raise and receive.
const express = require('express');

module.exports = function purchasing(ctx) {
  const { db, getSettings, auth, wrap, HttpError, bad, str, num, int, round2, validateAdjustment, applyAdjustment, ADJUSTMENT_TYPES } = ctx;
  const router = express.Router();
  const staff = auth('manager', 'purchasing'); // managers, or a custom role given the "purchasing" ability
  const adminOnly = auth('admin');
  const isAdmin = (u) => u.role === 'admin';

  // ---------- numbering ----------
  function nextNo(counterKey, prefix) {
    db.prepare('UPDATE settings SET value = CAST(value AS INTEGER) + 1 WHERE key = ?').run(counterKey);
    const n = int(db.prepare('SELECT value FROM settings WHERE key = ?').get(counterKey).value);
    return prefix + String(n).padStart(6, '0');
  }

  // =====================================================================
  // stock requests
  // =====================================================================
  const REQ_SELECT = `
    SELECT r.*, p.name AS product_name, p.sku, p.stock AS product_stock, p.cost AS product_cost,
           u.full_name AS requested_by_name, d.full_name AS decided_by_name
    FROM stock_requests r
    JOIN products p ON p.id = r.product_id
    JOIN users u ON u.id = r.requested_by
    LEFT JOIN users d ON d.id = r.decided_by`;

  function createStockRequest(product, adj, userId) {
    const no = nextNo('sr_counter', 'SR-');
    const r = db.prepare('INSERT INTO stock_requests (req_no, product_id, type, change, note, requested_by) VALUES (?,?,?,?,?,?)')
      .run(no, product.id, adj.type, adj.change, adj.note || null, userId);
    return db.prepare(`${REQ_SELECT} WHERE r.id = ?`).get(r.lastInsertRowid);
  }

  router.get('/stock-requests', staff, (req, res) => {
    const where = [];
    const params = [];
    if (!isAdmin(req.user) || req.query.mine === '1') { where.push('r.requested_by = ?'); params.push(req.user.id); }
    if (['pending', 'approved', 'rejected', 'cancelled'].includes(req.query.status)) { where.push('r.status = ?'); params.push(req.query.status); }
    res.json(db.prepare(`${REQ_SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY r.id DESC LIMIT 300`).all(...params));
  });

  router.post(
    '/stock-requests',
    staff,
    wrap((req, res) => {
      const p = db.prepare('SELECT * FROM products WHERE id = ?').get(int(req.body.product_id));
      if (!p) throw new HttpError(404, 'Product not found');
      res.status(201).json(createStockRequest(p, validateAdjustment(p, req.body), req.user.id));
    })
  );

  const loadReq = (id) => {
    const r = db.prepare(`${REQ_SELECT} WHERE r.id = ?`).get(id);
    if (!r) throw new HttpError(404, 'Request not found');
    return r;
  };

  router.post(
    '/stock-requests/:id/approve',
    adminOnly,
    wrap((req, res) => {
      const r = loadReq(req.params.id);
      if (r.status !== 'pending') throw bad(`This request is already ${r.status}`);
      const p = db.prepare('SELECT * FROM products WHERE id = ?').get(r.product_id);
      // the admin may correct the quantity while approving; the stock is checked again as it is now
      const change = req.body.change !== undefined && req.body.change !== '' ? int(req.body.change, 0) : r.change;
      const adj = validateAdjustment(p, { type: r.type, change, note: r.note });
      const decisionNote = str(req.body.note, 300);
      db.transaction(() => {
        applyAdjustment(p, { ...adj, note: `${adj.note ? adj.note + ' · ' : ''}approved by ${req.user.full_name} (${r.req_no})` }, r.requested_by, r.req_no);
        db.prepare("UPDATE stock_requests SET status='approved', change=?, decided_by=?, decided_at=datetime('now','localtime'), decision_note=? WHERE id=?")
          .run(adj.change, req.user.id, decisionNote || null, r.id);
      })();
      res.json(loadReq(r.id));
    })
  );

  router.post(
    '/stock-requests/:id/reject',
    adminOnly,
    wrap((req, res) => {
      const r = loadReq(req.params.id);
      if (r.status !== 'pending') throw bad(`This request is already ${r.status}`);
      const note = str(req.body.note, 300);
      if (!note) throw bad('Please give a short reason for rejecting');
      db.prepare("UPDATE stock_requests SET status='rejected', decided_by=?, decided_at=datetime('now','localtime'), decision_note=? WHERE id=?").run(req.user.id, note, r.id);
      res.json(loadReq(r.id));
    })
  );

  router.post(
    '/stock-requests/:id/cancel',
    staff,
    wrap((req, res) => {
      const r = loadReq(req.params.id);
      if (r.requested_by !== req.user.id && !isAdmin(req.user)) throw new HttpError(403, 'Only the person who asked (or an admin) can cancel this');
      if (r.status !== 'pending') throw bad(`This request is already ${r.status}`);
      db.prepare("UPDATE stock_requests SET status='cancelled', decided_by=?, decided_at=datetime('now','localtime') WHERE id=?").run(req.user.id, r.id);
      res.json(loadReq(r.id));
    })
  );

  // =====================================================================
  // suppliers
  // =====================================================================
  const SUP_SELECT = `SELECT s.*, (SELECT COUNT(*) FROM purchase_orders o WHERE o.supplier_id = s.id) AS po_count FROM suppliers s`;

  router.get('/suppliers', staff, (req, res) => {
    res.json(db.prepare(`${SUP_SELECT} ${req.query.all === '1' ? '' : 'WHERE s.active = 1'} ORDER BY s.name`).all());
  });

  const supplierBody = (b, cur) => {
    const out = {
      name: str(b.name ?? cur?.name, 100), contact: str(b.contact ?? cur?.contact, 100), phone: str(b.phone ?? cur?.phone, 40),
      email: str(b.email ?? cur?.email, 120), address: str(b.address ?? cur?.address, 200), notes: str(b.notes ?? cur?.notes, 300),
      active: (b.active ?? cur?.active ?? 1) ? 1 : 0,
    };
    if (!out.name) throw bad('Supplier name is required');
    return out;
  };
  const dupSupplier = (e) => (String(e.message).includes('UNIQUE') ? bad('A supplier with that name already exists') : e);

  router.post(
    '/suppliers',
    staff,
    wrap((req, res) => {
      const s = supplierBody(req.body);
      try {
        const r = db.prepare('INSERT INTO suppliers (name, contact, phone, email, address, notes, active) VALUES (@name,@contact,@phone,@email,@address,@notes,@active)').run(s);
        res.status(201).json(db.prepare(`${SUP_SELECT} WHERE s.id = ?`).get(r.lastInsertRowid));
      } catch (e) { throw dupSupplier(e); }
    })
  );

  router.put(
    '/suppliers/:id',
    staff,
    wrap((req, res) => {
      const cur = db.prepare('SELECT * FROM suppliers WHERE id = ?').get(req.params.id);
      if (!cur) throw new HttpError(404, 'Supplier not found');
      const s = supplierBody(req.body, cur);
      try {
        db.prepare('UPDATE suppliers SET name=@name, contact=@contact, phone=@phone, email=@email, address=@address, notes=@notes, active=@active WHERE id=@id').run({ ...s, id: cur.id });
      } catch (e) { throw dupSupplier(e); }
      res.json(db.prepare(`${SUP_SELECT} WHERE s.id = ?`).get(cur.id));
    })
  );

  router.delete(
    '/suppliers/:id',
    adminOnly,
    wrap((req, res) => {
      const cur = db.prepare('SELECT * FROM suppliers WHERE id = ?').get(req.params.id);
      if (!cur) throw new HttpError(404, 'Supplier not found');
      if (db.prepare('SELECT 1 FROM purchase_orders WHERE supplier_id = ? LIMIT 1').get(cur.id)) {
        db.prepare('UPDATE suppliers SET active = 0 WHERE id = ?').run(cur.id); // keep history intact
        return res.json({ ok: true, archived: true });
      }
      db.prepare('DELETE FROM suppliers WHERE id = ?').run(cur.id);
      res.json({ ok: true, archived: false });
    })
  );

  // =====================================================================
  // purchase orders
  // =====================================================================
  const PO_SELECT = `
    SELECT o.*, s.name AS supplier_name, s.contact AS supplier_contact, s.phone AS supplier_phone, s.email AS supplier_email, s.address AS supplier_address,
           u.full_name AS requested_by_name, a.full_name AS approved_by_name,
           (SELECT COALESCE(SUM(qty_ordered * unit_cost),0) FROM po_items i WHERE i.po_id = o.id) AS total,
           (SELECT COALESCE(SUM(qty_ordered),0) FROM po_items i WHERE i.po_id = o.id) AS units_ordered,
           (SELECT COALESCE(SUM(qty_received),0) FROM po_items i WHERE i.po_id = o.id) AS units_received,
           (SELECT COUNT(*) FROM po_items i WHERE i.po_id = o.id) AS line_count
    FROM purchase_orders o
    LEFT JOIN suppliers s ON s.id = o.supplier_id
    JOIN users u ON u.id = o.requested_by
    LEFT JOIN users a ON a.id = o.approved_by`;

  function loadPO(id) {
    const po = db.prepare(`${PO_SELECT} WHERE o.id = ?`).get(id);
    if (!po) throw new HttpError(404, 'Purchase order not found');
    po.total = round2(po.total);
    po.items = db.prepare('SELECT i.*, p.stock AS product_stock FROM po_items i LEFT JOIN products p ON p.id = i.product_id WHERE i.po_id = ? ORDER BY i.id').all(id)
      .map((i) => ({ ...i, remaining: i.qty_ordered - i.qty_received, line_total: round2(i.qty_ordered * i.unit_cost) }));
    po.events = db.prepare('SELECT e.*, u.full_name AS user_name FROM po_events e LEFT JOIN users u ON u.id = e.user_id WHERE e.po_id = ? ORDER BY e.id').all(id);
    return po;
  }
  const log = (poId, userId, action, note) => db.prepare('INSERT INTO po_events (po_id, user_id, action, note) VALUES (?,?,?,?)').run(poId, userId, action, note || null);
  const touch = (id) => db.prepare("UPDATE purchase_orders SET updated_at = datetime('now','localtime') WHERE id = ?").run(id);

  router.get('/purchase-orders', staff, (req, res) => {
    const where = [];
    const params = [];
    if (['draft', 'pending', 'approved', 'rejected', 'ordered', 'partial', 'received', 'cancelled'].includes(req.query.status)) { where.push('o.status = ?'); params.push(req.query.status); }
    if (req.query.open === '1') where.push("o.status IN ('approved','ordered','partial')");
    if (req.query.q) { where.push('(o.po_no LIKE ? OR s.name LIKE ?)'); const l = `%${str(req.query.q, 60)}%`; params.push(l, l); }
    if (req.query.supplier_id) { where.push('o.supplier_id = ?'); params.push(int(req.query.supplier_id)); }
    const rows = db.prepare(`${PO_SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY o.id DESC LIMIT 500`).all(...params);
    res.json(rows.map((r) => ({ ...r, total: round2(r.total) })));
  });

  router.get('/purchase-orders/:id', staff, wrap((req, res) => res.json(loadPO(req.params.id))));

  // validates the item list and the supplier
  function readBody(b) {
    const supplier_id = b.supplier_id === '' || b.supplier_id === null || b.supplier_id === undefined ? null : int(b.supplier_id);
    if (!supplier_id) throw bad('Choose a supplier');
    const sup = db.prepare('SELECT * FROM suppliers WHERE id = ?').get(supplier_id);
    if (!sup) throw bad('Supplier not found');
    const expected = str(b.expected_date, 10);
    if (expected && !/^\d{4}-\d{2}-\d{2}$/.test(expected)) throw bad('Expected date must be a valid date');
    if (!Array.isArray(b.items) || !b.items.length) throw bad('Add at least one product');
    if (b.items.length > 300) throw bad('Too many lines');
    const merged = new Map();
    for (const it of b.items) {
      const pid = int(it.product_id), qty = int(it.qty ?? it.qty_ordered), cost = round2(num(it.unit_cost, NaN));
      const p = db.prepare('SELECT * FROM products WHERE id = ?').get(pid);
      if (!p) throw bad('A product on the list no longer exists');
      if (!(qty > 0 && qty <= 1000000)) throw bad(`Quantity for "${p.name}" must be a whole number of 1 or more`);
      if (!(cost >= 0)) throw bad(`Unit cost for "${p.name}" must be a number of 0 or more`);
      const cur = merged.get(pid);
      if (cur) { cur.qty += qty; cur.cost = cost; } else merged.set(pid, { p, qty, cost });
    }
    return { supplier_id, expected_date: expected || null, notes: str(b.notes, 400), lines: [...merged.values()] };
  }

  // "submit" goes to the admin for approval, unless the admin switched approvals off (or the admin is the one submitting and approves it)
  const afterSubmit = (user, wantApprove) => (isAdmin(user) && wantApprove) || getSettings().po_approval === '0' ? 'approved' : 'pending';

  function setStatusFromSubmit(po, user, action) {
    const st = afterSubmit(user, action === 'approve');
    db.prepare('UPDATE purchase_orders SET status = ? WHERE id = ?').run(st, po);
    if (st === 'approved') {
      db.prepare("UPDATE purchase_orders SET approved_by = ?, approved_at = datetime('now','localtime') WHERE id = ?").run(user.id, po);
      log(po, user.id, 'approved', isAdmin(user) ? null : 'Approval is switched off, so it was approved automatically');
    } else log(po, user.id, 'submitted', null);
  }

  router.post(
    '/purchase-orders',
    staff,
    wrap((req, res) => {
      const b = readBody(req.body);
      const action = ['draft', 'submit', 'approve'].includes(req.body.action) ? req.body.action : 'draft';
      const id = db.transaction(() => {
        const r = db.prepare("INSERT INTO purchase_orders (po_no, supplier_id, status, requested_by, expected_date, notes) VALUES (?,?,'draft',?,?,?)")
          .run(nextNo('po_counter', 'PO-'), b.supplier_id, req.user.id, b.expected_date, b.notes || null);
        const ins = db.prepare('INSERT INTO po_items (po_id, product_id, name, sku, qty_ordered, unit_cost) VALUES (?,?,?,?,?,?)');
        for (const l of b.lines) ins.run(r.lastInsertRowid, l.p.id, l.p.name, l.p.sku, l.qty, l.cost);
        log(r.lastInsertRowid, req.user.id, 'created', null);
        if (action !== 'draft') setStatusFromSubmit(r.lastInsertRowid, req.user, action);
        return r.lastInsertRowid;
      })();
      res.status(201).json(loadPO(id));
    })
  );

  // anyone who raised a PO may edit it while it is a draft; the admin may edit any PO that is still open
  router.put(
    '/purchase-orders/:id',
    staff,
    wrap((req, res) => {
      const po = loadPO(req.params.id);
      const admin = isAdmin(req.user);
      if (admin ? ['received', 'cancelled', 'rejected'].includes(po.status) : !(po.status === 'draft' && po.requested_by === req.user.id))
        throw new HttpError(403, admin ? `A ${po.status} purchase order cannot be edited` : 'Only your own draft can be edited. Ask an admin to change it.');
      const b = readBody(req.body);
      db.transaction(() => {
        db.prepare("UPDATE purchase_orders SET supplier_id=?, expected_date=?, notes=? WHERE id=?").run(b.supplier_id, b.expected_date, b.notes || null, po.id);
        const existing = new Map(po.items.map((i) => [i.product_id, i]));
        const keep = new Set();
        for (const l of b.lines) {
          const cur = existing.get(l.p.id);
          if (cur) {
            if (l.qty < cur.qty_received) throw bad(`"${l.p.name}": ${cur.qty_received} already received, so the quantity cannot go below that`);
            db.prepare('UPDATE po_items SET qty_ordered=?, unit_cost=? WHERE id=?').run(l.qty, l.cost, cur.id);
            keep.add(cur.id);
          } else {
            keep.add(db.prepare('INSERT INTO po_items (po_id, product_id, name, sku, qty_ordered, unit_cost) VALUES (?,?,?,?,?,?)').run(po.id, l.p.id, l.p.name, l.p.sku, l.qty, l.cost).lastInsertRowid);
          }
        }
        for (const i of po.items) {
          if (keep.has(i.id)) continue;
          if (i.qty_received > 0) throw bad(`"${i.name}" was already received and cannot be removed`);
          db.prepare('DELETE FROM po_items WHERE id = ?').run(i.id);
        }
        // a PO that was partly received may now be fully received
        if (po.status === 'partial') {
          const left = db.prepare('SELECT COUNT(*) c FROM po_items WHERE po_id = ? AND qty_received < qty_ordered').get(po.id).c;
          if (!left) db.prepare("UPDATE purchase_orders SET status='received', received_at=datetime('now','localtime') WHERE id=?").run(po.id);
        }
        touch(po.id);
        log(po.id, req.user.id, 'edited', null);
      })();
      res.json(loadPO(po.id));
    })
  );

  router.post(
    '/purchase-orders/:id/submit',
    staff,
    wrap((req, res) => {
      const po = loadPO(req.params.id);
      if (po.status !== 'draft') throw bad('Only a draft can be submitted');
      if (po.requested_by !== req.user.id && !isAdmin(req.user)) throw new HttpError(403, 'Only the person who raised it can submit it');
      db.transaction(() => { setStatusFromSubmit(po.id, req.user, 'submit'); touch(po.id); })();
      res.json(loadPO(po.id));
    })
  );

  router.post(
    '/purchase-orders/:id/approve',
    adminOnly,
    wrap((req, res) => {
      const po = loadPO(req.params.id);
      if (!['draft', 'pending'].includes(po.status)) throw bad(`A ${po.status} purchase order cannot be approved`);
      const note = str(req.body.note, 300);
      db.transaction(() => {
        db.prepare("UPDATE purchase_orders SET status='approved', approved_by=?, approved_at=datetime('now','localtime'), decision_note=? WHERE id=?").run(req.user.id, note || null, po.id);
        log(po.id, req.user.id, 'approved', note);
        touch(po.id);
      })();
      res.json(loadPO(po.id));
    })
  );

  router.post(
    '/purchase-orders/:id/reject',
    adminOnly,
    wrap((req, res) => {
      const po = loadPO(req.params.id);
      if (po.status !== 'pending') throw bad('Only a PO that is awaiting approval can be rejected');
      const note = str(req.body.note, 300);
      if (!note) throw bad('Please give a short reason for rejecting');
      db.transaction(() => {
        db.prepare("UPDATE purchase_orders SET status='rejected', approved_by=?, approved_at=datetime('now','localtime'), decision_note=? WHERE id=?").run(req.user.id, note, po.id);
        log(po.id, req.user.id, 'rejected', note);
        touch(po.id);
      })();
      res.json(loadPO(po.id));
    })
  );

  router.post(
    '/purchase-orders/:id/order',
    staff,
    wrap((req, res) => {
      const po = loadPO(req.params.id);
      if (po.status !== 'approved') throw bad('Only an approved purchase order can be marked as ordered');
      db.transaction(() => {
        db.prepare("UPDATE purchase_orders SET status='ordered', ordered_at=datetime('now','localtime') WHERE id=?").run(po.id);
        log(po.id, req.user.id, 'ordered', str(req.body.note, 300) || 'Sent to the supplier');
        touch(po.id);
      })();
      res.json(loadPO(po.id));
    })
  );

  // goods arrive: adds the stock (an IN line in each product's ledger)
  router.post(
    '/purchase-orders/:id/receive',
    staff,
    wrap((req, res) => {
      const po = loadPO(req.params.id);
      if (!['approved', 'ordered', 'partial'].includes(po.status)) throw bad(po.status === 'received' ? 'This purchase order is already fully received' : `A ${po.status} purchase order cannot be received`);
      const lines = Array.isArray(req.body.lines) ? req.body.lines.map((l) => ({ id: int(l.item_id), qty: int(l.qty) })).filter((l) => l.qty !== 0) : [];
      if (!lines.length) throw bad('Enter how many units arrived');
      const updateCost = req.body.update_cost !== false && req.body.update_cost !== 'false' && req.body.update_cost !== 0;
      const note = str(req.body.note, 300);
      const byId = new Map(po.items.map((i) => [i.id, i]));
      for (const l of lines) {
        const it = byId.get(l.id);
        if (!it) throw bad('A line does not belong to this purchase order');
        if (l.qty < 0 || l.qty > it.remaining) throw bad(`"${it.name}": only ${it.remaining} still to receive`);
        if (!it.product_id) throw bad(`"${it.name}" no longer exists in the product list`);
      }
      db.transaction(() => {
        const summary = [];
        for (const l of lines) {
          const it = byId.get(l.id);
          db.prepare('UPDATE po_items SET qty_received = qty_received + ? WHERE id = ?').run(l.qty, it.id);
          db.prepare('UPDATE products SET stock = stock + ? WHERE id = ?').run(l.qty, it.product_id);
          if (updateCost) db.prepare('UPDATE products SET cost = ? WHERE id = ?').run(it.unit_cost, it.product_id);
          db.prepare('INSERT INTO stock_movements (product_id, change, reason, type, note, unit_cost, ref, user_id) VALUES (?,?,?,?,?,?,?,?)')
            .run(it.product_id, l.qty, `Received — ${po.po_no}`, 'received', note || null, it.unit_cost, po.po_no, req.user.id);
          summary.push(`${l.qty} × ${it.name}`);
        }
        const left = db.prepare('SELECT COUNT(*) c FROM po_items WHERE po_id = ? AND qty_received < qty_ordered').get(po.id).c;
        db.prepare("UPDATE purchase_orders SET status = ?, received_at = CASE WHEN ? = 0 THEN datetime('now','localtime') ELSE received_at END WHERE id = ?")
          .run(left ? 'partial' : 'received', left, po.id);
        log(po.id, req.user.id, left ? 'partly received' : 'received', `${summary.join(', ')}${note ? ' — ' + note : ''}`);
        touch(po.id);
      })();
      res.json(loadPO(po.id));
    })
  );

  // admin: stop waiting for the rest of a partly received order
  router.post(
    '/purchase-orders/:id/close',
    adminOnly,
    wrap((req, res) => {
      const po = loadPO(req.params.id);
      if (po.status !== 'partial') throw bad('Only a partly received purchase order can be closed short');
      db.transaction(() => {
        db.prepare("UPDATE purchase_orders SET status='received', received_at=datetime('now','localtime') WHERE id=?").run(po.id);
        log(po.id, req.user.id, 'closed short', str(req.body.note, 300) || 'The rest will not arrive');
        touch(po.id);
      })();
      res.json(loadPO(po.id));
    })
  );

  router.post(
    '/purchase-orders/:id/cancel',
    staff,
    wrap((req, res) => {
      const po = loadPO(req.params.id);
      if (['received', 'cancelled'].includes(po.status)) throw bad(`This purchase order is already ${po.status}`);
      if (!isAdmin(req.user) && !(po.requested_by === req.user.id && ['draft', 'pending'].includes(po.status)))
        throw new HttpError(403, 'You can cancel your own draft or waiting purchase order. An admin can cancel the others.');
      const note = str(req.body.note, 300);
      db.transaction(() => {
        db.prepare("UPDATE purchase_orders SET status='cancelled' WHERE id=?").run(po.id);
        log(po.id, req.user.id, 'cancelled', note);
        touch(po.id);
      })();
      res.json(loadPO(po.id));
    })
  );

  router.delete(
    '/purchase-orders/:id',
    staff,
    wrap((req, res) => {
      const po = loadPO(req.params.id);
      const ok = isAdmin(req.user) ? ['draft', 'cancelled', 'rejected'].includes(po.status) : po.status === 'draft' && po.requested_by === req.user.id;
      if (!ok) throw new HttpError(403, isAdmin(req.user) ? 'Only a draft, cancelled or rejected purchase order can be deleted' : 'You can only delete your own draft');
      db.prepare('DELETE FROM purchase_orders WHERE id = ?').run(po.id);
      res.json({ ok: true });
    })
  );

  // counts for the badge on the Purchasing tab and the dashboard
  router.get('/purchasing/summary', staff, (req, res) => {
    const admin = isAdmin(req.user);
    const reqs = db.prepare(`SELECT COUNT(*) c FROM stock_requests WHERE status = 'pending' ${admin ? '' : 'AND requested_by = ?'}`).get(...(admin ? [] : [req.user.id])).c;
    const pos = db.prepare(`SELECT COUNT(*) c FROM purchase_orders WHERE status = 'pending' ${admin ? '' : 'AND requested_by = ?'}`).get(...(admin ? [] : [req.user.id])).c;
    const open = db.prepare("SELECT COUNT(*) c FROM purchase_orders WHERE status IN ('approved','ordered','partial')").get().c;
    res.json({ pending_requests: reqs, pending_pos: pos, open_pos: open, awaiting_approval: reqs + pos, admin });
  });

  return { router, createStockRequest, ADJUSTMENT_TYPES };
};
