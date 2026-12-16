# Database files

The POS stores everything in one SQLite file, `data/pos.db`, which the app creates by itself on first start.

| File | What it is |
|---|---|
| `schema.sql` | All tables and indexes, with a comment on what each table holds |
| `seed.sql` | Starter data: default settings, 3 accounts, 6 categories, 20 sample products |

Build a fresh database by hand:

```bash
sqlite3 pos.db < database/schema.sql
sqlite3 pos.db < database/seed.sql
```

Open `data/pos.db` (stop the server first, or copy it) in **DB Browser for SQLite** to look at or edit the data. For a backup use Settings → Backup in the app.

Tables: `suppliers`, `purchase_orders`, `po_items`, `po_events`, `stock_requests` (purchasing and approvals), `stock_movements` (the IN / OUT ledger), `sale_serials` (serial number of every unit sold), `users` (role, custom role name, abilities, menu tabs), `categories`, `products`, `customers`, `sales`, `sale_items`, `stock_movements`, `settings` (store details, switches, tab lists, logo), `held_sales`, `shifts`.
