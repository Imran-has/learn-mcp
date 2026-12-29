-- Migration 0002: Normalize to 3NF
--
-- 1NF: one value per cell → split "Widget A, Widget B" rows into separate order_items
-- 2NF: every non-key column depends on the whole key → separate customers, products, categories
-- 3NF: no column depends on another non-key column → category moved out of products
-- Exception (copy on purpose): unit_price stays on order_items so a later price change
-- does not alter historical revenue figures.

-- Categories (3NF: category_name depends only on category_id, not on product)
CREATE TABLE IF NOT EXISTS categories (
  org_id      TEXT         NOT NULL,
  category_id TEXT         NOT NULL,
  name        TEXT         NOT NULL,
  PRIMARY KEY (org_id, category_id)
);

-- Products (3NF: name and category depend only on product_id)
CREATE TABLE IF NOT EXISTS products (
  org_id      TEXT         NOT NULL,
  product_id  TEXT         NOT NULL,
  name        TEXT         NOT NULL,
  category_id TEXT         NOT NULL,
  list_price  NUMERIC(10,2) NOT NULL CHECK (list_price >= 0),
  PRIMARY KEY (org_id, product_id),
  FOREIGN KEY (org_id, category_id) REFERENCES categories (org_id, category_id)
);

-- Customers (3NF: name, email, city depend only on customer_id)
CREATE TABLE IF NOT EXISTS customers (
  org_id      TEXT         NOT NULL,
  customer_id TEXT         NOT NULL,
  name        TEXT         NOT NULL,
  email       TEXT         NOT NULL,
  city        TEXT         NOT NULL,
  PRIMARY KEY (org_id, customer_id),
  UNIQUE (org_id, email)
);

-- Orders (one row per order, links customer)
CREATE TABLE IF NOT EXISTS orders (
  org_id      TEXT         NOT NULL,
  order_id    TEXT         NOT NULL,
  customer_id TEXT         NOT NULL,
  order_date  DATE         NOT NULL,
  PRIMARY KEY (org_id, order_id),
  FOREIGN KEY (org_id, customer_id) REFERENCES customers (org_id, customer_id)
);

-- Order items (1NF: one product per row; unit_price is a deliberate copy)
CREATE TABLE IF NOT EXISTS order_items (
  org_id      TEXT         NOT NULL,
  order_id    TEXT         NOT NULL,
  product_id  TEXT         NOT NULL,
  quantity    INT          NOT NULL CHECK (quantity > 0),
  unit_price  NUMERIC(10,2) NOT NULL CHECK (unit_price >= 0),
  PRIMARY KEY (org_id, order_id, product_id),
  FOREIGN KEY (org_id, order_id)   REFERENCES orders   (org_id, order_id),
  FOREIGN KEY (org_id, product_id) REFERENCES products (org_id, product_id)
);

-- Seed normalized data for demo-org
-- Categories
INSERT INTO categories (org_id, category_id, name) VALUES
  ('demo-org','cat-widgets','Widgets'),
  ('demo-org','cat-gadgets','Gadgets')
ON CONFLICT DO NOTHING;

-- Products
INSERT INTO products (org_id, product_id, name, category_id, list_price) VALUES
  ('demo-org','prod-widget-a','Widget A','cat-widgets',25.00),
  ('demo-org','prod-widget-b','Widget B','cat-widgets',40.00),
  ('demo-org','prod-gadget-pro','Gadget Pro','cat-gadgets',120.00)
ON CONFLICT DO NOTHING;

-- Customers (one canonical city per customer — the flat table had duplicates)
INSERT INTO customers (org_id, customer_id, name, email, city) VALUES
  ('demo-org','cust-ahmed','Ahmed Khan','ahmed@karachi.pk','Karachi'),
  ('demo-org','cust-sara','Sara Ali','sara@lahore.pk','Lahore'),
  ('demo-org','cust-bilal','Bilal Raza','bilal@isb.pk','Islamabad'),
  ('demo-org','cust-zara','Zara Noor','zara@khi.pk','Karachi')
ON CONFLICT DO NOTHING;

-- Orders and items (each former multi-product row is now split)
INSERT INTO orders (org_id, order_id, customer_id, order_date) VALUES
  ('demo-org','ord-001','cust-ahmed','2026-01-05'),
  ('demo-org','ord-002','cust-ahmed','2026-01-10'),
  ('demo-org','ord-003','cust-sara', '2026-01-15'),
  ('demo-org','ord-004','cust-bilal','2026-02-01'),
  ('demo-org','ord-005','cust-ahmed','2026-02-14'),
  ('demo-org','ord-006','cust-sara', '2026-03-01'),
  ('demo-org','ord-007','cust-zara', '2026-03-20'),
  ('demo-org','ord-008','cust-bilal','2026-04-05'),
  ('demo-org','ord-009','cust-zara', '2026-04-18'),
  ('demo-org','ord-010','cust-ahmed','2026-05-01'),
  ('demo-org','ord-011','cust-sara', '2026-05-15'),
  ('demo-org','ord-012','cust-bilal','2026-06-01'),
  ('demo-org','ord-013','cust-zara', '2026-06-20'),
  ('demo-org','ord-014','cust-ahmed','2026-07-04'),
  ('demo-org','ord-015','cust-sara', '2026-07-15'),
  ('demo-org','ord-016','cust-bilal','2026-08-01'),
  ('demo-org','ord-017','cust-zara', '2026-08-20'),
  ('demo-org','ord-018','cust-ahmed','2026-09-05'),
  ('demo-org','ord-019','cust-sara', '2026-09-18'),
  ('demo-org','ord-020','cust-bilal','2026-10-01')
ON CONFLICT DO NOTHING;

INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES
  ('demo-org','ord-001','prod-widget-a',3,25.00),
  ('demo-org','ord-002','prod-widget-b',1,40.00),
  ('demo-org','ord-003','prod-widget-a',2,25.00),   -- was "Widget A, Widget B" row split in 1NF
  ('demo-org','ord-003','prod-widget-b',2,40.00),
  ('demo-org','ord-004','prod-gadget-pro',1,120.00),
  ('demo-org','ord-005','prod-gadget-pro',1,115.00), -- sale price recorded as charged
  ('demo-org','ord-006','prod-widget-a',5,25.00),
  ('demo-org','ord-007','prod-widget-b',2,40.00),
  ('demo-org','ord-008','prod-widget-a',4,25.00),
  ('demo-org','ord-009','prod-gadget-pro',2,120.00),
  ('demo-org','ord-010','prod-widget-a',6,25.00),
  ('demo-org','ord-011','prod-gadget-pro',1,120.00),
  ('demo-org','ord-012','prod-widget-b',3,40.00),
  ('demo-org','ord-013','prod-widget-a',2,25.00),
  ('demo-org','ord-014','prod-widget-b',1,40.00),
  ('demo-org','ord-015','prod-widget-a',3,25.00),
  ('demo-org','ord-016','prod-gadget-pro',2,120.00),
  ('demo-org','ord-017','prod-widget-b',4,40.00),
  ('demo-org','ord-018','prod-gadget-pro',1,120.00),
  ('demo-org','ord-019','prod-widget-b',2,40.00),
  ('demo-org','ord-020','prod-widget-a',5,25.00)
ON CONFLICT DO NOTHING;
