# Step 05 Notes

Live `/mcp` URL: https://learn-mcp-step-05.aiworkerss.workers.dev/mcp

## What I built

Replaced Workers KV notes with a Neon serverless Postgres database. Added a relational schema for Stockroom's sales data (customers, products, orders) normalised to 3NF, and read-only schema-inspection tools.

## Schema design decisions

| Table | Normal form decision |
|---|---|
| `customers` | 3NF — name, email, org_id only; no derived columns |
| `products` | 3NF — sku, name, price, org_id; category in separate table |
| `orders` | 3NF — order header with foreign key to customer |
| `order_items` | 3NF — line items with foreign key to order and product |

Every table carries `org_id` for row-level security in step 6.

## Key learnings

- Neon serverless Postgres connects from a Cloudflare Worker via the `@neondatabase/serverless` driver (WebSockets over HTTP).
- 1NF removes repeating groups, 2NF removes partial dependencies, 3NF removes transitive dependencies.
- Schema-inspection tools (`list_tables`, `describe_table`) let the model understand the database without hard-coded knowledge.
- Never return all rows — paginate and summarise from the start.
- The `DATABASE_URL` secret is stored in `.dev.vars` locally and `wrangler secret put` in production.
