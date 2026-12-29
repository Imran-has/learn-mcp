-- Migration 0001: Create staging schema with flat sales table
-- This is the messy spreadsheet — one row per order line,
-- repeating customer and product details on every row.

CREATE SCHEMA IF NOT EXISTS staging;

CREATE TABLE IF NOT EXISTS staging.flat_sales (
  id          SERIAL PRIMARY KEY,
  order_date  DATE         NOT NULL,
  customer_name  TEXT      NOT NULL,
  customer_email TEXT      NOT NULL,
  customer_city  TEXT      NOT NULL,
  -- Anomaly: products sometimes crammed into one cell, e.g. "Widget A, Widget B"
  products    TEXT         NOT NULL,
  -- Anomaly: price repeated on every row; can drift from catalog
  unit_price  NUMERIC(10,2) NOT NULL,
  quantity    INT          NOT NULL,
  org_id      TEXT         NOT NULL
);

-- Seed: one demo company (we'll add your personal org later via the seed script)
INSERT INTO staging.flat_sales
  (order_date, customer_name, customer_email, customer_city, products, unit_price, quantity, org_id)
VALUES
  ('2026-01-05','Ahmed Khan','ahmed@karachi.pk','Karachi','Widget A',25.00,3,'demo-org'),
  ('2026-01-10','Ahmed Khan','ahmed@karachi.pk','Lahore','Widget B',40.00,1,'demo-org'),  -- city anomaly
  ('2026-01-15','Sara Ali','sara@lahore.pk','Lahore','Widget A, Widget B',25.00,2,'demo-org'), -- multi-product anomaly
  ('2026-02-01','Bilal Raza','bilal@isb.pk','Islamabad','Gadget Pro',120.00,1,'demo-org'),
  ('2026-02-14','Ahmed Khan','ahmed@karachi.pk','Karachi','Gadget Pro',115.00,1,'demo-org'), -- price anomaly
  ('2026-03-01','Sara Ali','sara@lahore.pk','Lahore','Widget A',25.00,5,'demo-org'),
  ('2026-03-20','Zara Noor','zara@khi.pk','Karachi','Widget B',40.00,2,'demo-org'),
  ('2026-04-05','Bilal Raza','bilal@isb.pk','Islamabad','Widget A',25.00,4,'demo-org'),
  ('2026-04-18','Zara Noor','zara@khi.pk','Karachi','Gadget Pro',120.00,2,'demo-org'),
  ('2026-05-01','Ahmed Khan','ahmed@karachi.pk','Karachi','Widget A',25.00,6,'demo-org'),
  ('2026-05-15','Sara Ali','sara@lahore.pk','Lahore','Gadget Pro',120.00,1,'demo-org'),
  ('2026-06-01','Bilal Raza','bilal@isb.pk','Islamabad','Widget B',40.00,3,'demo-org'),
  ('2026-06-20','Zara Noor','zara@khi.pk','Karachi','Widget A',25.00,2,'demo-org'),
  ('2026-07-04','Ahmed Khan','ahmed@karachi.pk','Karachi','Widget B',40.00,1,'demo-org'),
  ('2026-07-15','Sara Ali','sara@lahore.pk','Lahore','Widget A',25.00,3,'demo-org'),
  ('2026-08-01','Bilal Raza','bilal@isb.pk','Islamabad','Gadget Pro',120.00,2,'demo-org'),
  ('2026-08-20','Zara Noor','zara@khi.pk','Karachi','Widget B',40.00,4,'demo-org'),
  ('2026-09-05','Ahmed Khan','ahmed@karachi.pk','Karachi','Gadget Pro',120.00,1,'demo-org'),
  ('2026-09-18','Sara Ali','sara@lahore.pk','Lahore','Widget B',40.00,2,'demo-org'),
  ('2026-10-01','Bilal Raza','bilal@isb.pk','Islamabad','Widget A',25.00,5,'demo-org');
