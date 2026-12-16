-- Starter data: default settings, 3 sign-in accounts, categories and 20 sample products.
-- Default logins: admin / admin123, manager / manager123, cashier / cashier123 (CHANGE THEM). Passwords are stored as bcrypt hashes.
-- Delete the sample products and categories before real use if you don't want them.

BEGIN;
INSERT INTO settings (key, value) VALUES ('store_name', 'My Store');
INSERT INTO settings (key, value) VALUES ('serial_prefix', 'SN-');
INSERT INTO settings (key, value) VALUES ('serial_counter', '0');
INSERT INTO settings (key, value) VALUES ('store_logo', '');
INSERT INTO settings (key, value) VALUES ('store_address', '123 Main Street');
INSERT INTO settings (key, value) VALUES ('store_phone', '');
INSERT INTO settings (key, value) VALUES ('currency_symbol', '$');
INSERT INTO settings (key, value) VALUES ('tax_rate', '8');
INSERT INTO settings (key, value) VALUES ('tax_inclusive', '0');
INSERT INTO settings (key, value) VALUES ('receipt_footer', 'Thank you for shopping with us!');
INSERT INTO settings (key, value) VALUES ('receipt_counter', '0');
INSERT INTO settings (key, value) VALUES ('store_legal_name', '');
INSERT INTO settings (key, value) VALUES ('store_tin', '');
INSERT INTO settings (key, value) VALUES ('tax_status', '');
INSERT INTO settings (key, value) VALUES ('receipt_title', 'SALES INVOICE');
INSERT INTO settings (key, value) VALUES ('permit_no', '');
INSERT INTO settings (key, value) VALUES ('machine_id', '');
INSERT INTO settings (key, value) VALUES ('receipt_prefix', 'INV-');
INSERT INTO settings (key, value) VALUES ('receipt_digits', '6');
INSERT INTO settings (key, value) VALUES ('receipt_header_extra', '');
INSERT INTO settings (key, value) VALUES ('receipt_footer_extra', '');
INSERT INTO settings (key, value) VALUES ('feature_scanner', '1');
INSERT INTO settings (key, value) VALUES ('feature_customers', '1');
INSERT INTO settings (key, value) VALUES ('feature_discounts', '1');
INSERT INTO settings (key, value) VALUES ('feature_hold', '1');
INSERT INTO settings (key, value) VALUES ('feature_shifts', '0');
INSERT INTO settings (key, value) VALUES ('pay_cash', '1');
INSERT INTO settings (key, value) VALUES ('pay_card', '1');
INSERT INTO settings (key, value) VALUES ('pay_ewallet', '1');
INSERT INTO settings (key, value) VALUES ('pay_other', '1');
INSERT INTO settings (key, value) VALUES ('cashier_discount', '1');
INSERT INTO settings (key, value) VALUES ('cashier_max_discount', '100');
INSERT INTO settings (key, value) VALUES ('cashier_history', '1');
INSERT INTO settings (key, value) VALUES ('menu_cashier', 'register,sales,customers,shift,settings');
INSERT INTO settings (key, value) VALUES ('menu_manager', 'dashboard,register,inventory,purchasing,sales,customers,shift,reports,settings');
INSERT INTO settings (key, value) VALUES ('stock_approval', '1');
INSERT INTO settings (key, value) VALUES ('po_approval', '1');
INSERT INTO settings (key, value) VALUES ('po_counter', '0');
INSERT INTO settings (key, value) VALUES ('sr_counter', '0');
INSERT INTO settings (key, value) VALUES ('migr_purchasing_tab', '1');

INSERT INTO users (id, username, full_name, password_hash, role, active, created_at, perms, role_title, menu) VALUES (1, 'admin', 'Administrator', '$2b$10$oe2mp43Y1eg4clB99RR8BufjN0YK05AvAUsx9ok8zlK4D4jT2/Er2', 'admin', 1, '2026-12-16 08:52:06', NULL, NULL, NULL);
INSERT INTO users (id, username, full_name, password_hash, role, active, created_at, perms, role_title, menu) VALUES (2, 'manager', 'Store Manager', '$2b$10$9bDXF7Hng3Q45hxeVYe6fOi67MiNOj8uQze5Nj8o73hBVbuPEqG4O', 'manager', 1, '2026-12-16 08:52:06', NULL, NULL, NULL);
INSERT INTO users (id, username, full_name, password_hash, role, active, created_at, perms, role_title, menu) VALUES (3, 'cashier', 'Front Cashier', '$2b$10$UAtShQX4GGR08pKZIHbwqORm00DX5C6GfQA95i.wVyYkbLxvL8pOO', 'cashier', 1, '2026-12-16 08:52:06', NULL, NULL, NULL);

INSERT INTO categories (id, name, color) VALUES (1, 'Beverages', '#2563eb');
INSERT INTO categories (id, name, color) VALUES (2, 'Snacks', '#d97706');
INSERT INTO categories (id, name, color) VALUES (3, 'Bakery', '#b45309');
INSERT INTO categories (id, name, color) VALUES (4, 'Grocery', '#16a34a');
INSERT INTO categories (id, name, color) VALUES (5, 'Household', '#7c3aed');
INSERT INTO categories (id, name, color) VALUES (6, 'Personal Care', '#db2777');

INSERT INTO products (id, sku, barcode, name, category_id, price, cost, stock, low_stock_threshold, taxable, active, created_at, serial_mode) VALUES (1, 'BEV-001', '4800000000019', 'Bottled Water 500ml', 1, 1.0, 0.4, 120, 20, 1, 1, '2026-12-16 08:52:06', '');
INSERT INTO products (id, sku, barcode, name, category_id, price, cost, stock, low_stock_threshold, taxable, active, created_at, serial_mode) VALUES (2, 'BEV-002', '4800000000026', 'Cola 330ml Can', 1, 1.5, 0.7, 96, 24, 1, 1, '2026-12-16 08:52:06', '');
INSERT INTO products (id, sku, barcode, name, category_id, price, cost, stock, low_stock_threshold, taxable, active, created_at, serial_mode) VALUES (3, 'BEV-003', '4800000000033', 'Orange Juice 1L', 1, 3.25, 1.8, 40, 10, 1, 1, '2026-12-16 08:52:06', '');
INSERT INTO products (id, sku, barcode, name, category_id, price, cost, stock, low_stock_threshold, taxable, active, created_at, serial_mode) VALUES (4, 'BEV-004', '4800000000040', 'Iced Coffee', 1, 2.75, 1.1, 48, 10, 1, 1, '2026-12-16 08:52:06', '');
INSERT INTO products (id, sku, barcode, name, category_id, price, cost, stock, low_stock_threshold, taxable, active, created_at, serial_mode) VALUES (5, 'SNK-001', '4800000000057', 'Potato Chips 150g', 2, 2.5, 1.2, 60, 12, 1, 1, '2026-12-16 08:52:06', '');
INSERT INTO products (id, sku, barcode, name, category_id, price, cost, stock, low_stock_threshold, taxable, active, created_at, serial_mode) VALUES (6, 'SNK-002', '4800000000064', 'Chocolate Bar', 2, 1.75, 0.8, 80, 15, 1, 1, '2026-12-16 08:52:06', '');
INSERT INTO products (id, sku, barcode, name, category_id, price, cost, stock, low_stock_threshold, taxable, active, created_at, serial_mode) VALUES (7, 'SNK-003', '4800000000071', 'Salted Peanuts 200g', 2, 2.2, 1.0, 35, 10, 1, 1, '2026-12-16 08:52:06', '');
INSERT INTO products (id, sku, barcode, name, category_id, price, cost, stock, low_stock_threshold, taxable, active, created_at, serial_mode) VALUES (8, 'BAK-001', '4800000000088', 'Butter Croissant', 3, 2.0, 0.9, 25, 8, 1, 1, '2026-12-16 08:52:06', '');
INSERT INTO products (id, sku, barcode, name, category_id, price, cost, stock, low_stock_threshold, taxable, active, created_at, serial_mode) VALUES (9, 'BAK-002', '4800000000095', 'Sourdough Loaf', 3, 4.5, 2.2, 14, 5, 0, 1, '2026-12-16 08:52:06', '');
INSERT INTO products (id, sku, barcode, name, category_id, price, cost, stock, low_stock_threshold, taxable, active, created_at, serial_mode) VALUES (10, 'BAK-003', '4800000000101', 'Blueberry Muffin', 3, 2.4, 1.0, 18, 6, 1, 1, '2026-12-16 08:52:06', '');
INSERT INTO products (id, sku, barcode, name, category_id, price, cost, stock, low_stock_threshold, taxable, active, created_at, serial_mode) VALUES (11, 'GRO-001', '4800000000118', 'Eggs (dozen)', 4, 3.8, 2.6, 30, 8, 0, 1, '2026-12-16 08:52:06', '');
INSERT INTO products (id, sku, barcode, name, category_id, price, cost, stock, low_stock_threshold, taxable, active, created_at, serial_mode) VALUES (12, 'GRO-002', '4800000000125', 'Whole Milk 1L', 4, 1.9, 1.2, 45, 12, 0, 1, '2026-12-16 08:52:06', '');
INSERT INTO products (id, sku, barcode, name, category_id, price, cost, stock, low_stock_threshold, taxable, active, created_at, serial_mode) VALUES (13, 'GRO-003', '4800000000132', 'Basmati Rice 1kg', 4, 3.1, 1.9, 50, 10, 0, 1, '2026-12-16 08:52:06', '');
INSERT INTO products (id, sku, barcode, name, category_id, price, cost, stock, low_stock_threshold, taxable, active, created_at, serial_mode) VALUES (14, 'GRO-004', '4800000000149', 'Spaghetti 500g', 4, 1.6, 0.8, 65, 12, 0, 1, '2026-12-16 08:52:06', '');
INSERT INTO products (id, sku, barcode, name, category_id, price, cost, stock, low_stock_threshold, taxable, active, created_at, serial_mode) VALUES (15, 'HOU-001', '4800000000156', 'Dish Soap 500ml', 5, 2.9, 1.4, 28, 6, 1, 1, '2026-12-16 08:52:06', '');
INSERT INTO products (id, sku, barcode, name, category_id, price, cost, stock, low_stock_threshold, taxable, active, created_at, serial_mode) VALUES (16, 'HOU-002', '4800000000163', 'Paper Towels 2pk', 5, 4.2, 2.3, 22, 6, 1, 1, '2026-12-16 08:52:06', '');
INSERT INTO products (id, sku, barcode, name, category_id, price, cost, stock, low_stock_threshold, taxable, active, created_at, serial_mode) VALUES (17, 'HOU-003', '4800000000170', 'Laundry Detergent 1L', 5, 7.5, 4.1, 3, 5, 1, 1, '2026-12-16 08:52:06', '');
INSERT INTO products (id, sku, barcode, name, category_id, price, cost, stock, low_stock_threshold, taxable, active, created_at, serial_mode) VALUES (18, 'PER-001', '4800000000187', 'Shampoo 250ml', 6, 5.6, 3.0, 20, 5, 1, 1, '2026-12-16 08:52:06', '');
INSERT INTO products (id, sku, barcode, name, category_id, price, cost, stock, low_stock_threshold, taxable, active, created_at, serial_mode) VALUES (19, 'PER-002', '4800000000194', 'Toothpaste 100g', 6, 3.4, 1.6, 36, 8, 1, 1, '2026-12-16 08:52:06', '');
INSERT INTO products (id, sku, barcode, name, category_id, price, cost, stock, low_stock_threshold, taxable, active, created_at, serial_mode) VALUES (20, 'PER-003', '4800000000200', 'Hand Soap Bar', 6, 1.2, 0.5, 70, 15, 1, 1, '2026-12-16 08:52:06', '');

COMMIT;
