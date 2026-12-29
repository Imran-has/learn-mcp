# Step 21 Notes

Live `/mcp` URL: https://learn-mcp-step-21.aiworkerss.workers.dev/mcp

## What I built

Stockroom Inventory — a complete, client-ready MCP app for inventory management, built on top of all previous steps.

## Core features (required)

| Feature | Implementation |
|---|---|
| Auth + multi-tenancy | Better Auth + D1, org plugin, RLS on all tables |
| Inventory database | Neon: products, warehouses, stock_levels, movements |
| CRUD tools | `list_products`, `get_product`, `create_product`, `update_stock`, `record_movement` |
| Semantic search | pgvector: search products by description ("something for cold storage") |
| Generative UI | Inventory dashboard widget, product detail card, movement history chart |
| Security | Elicitation on destructive actions, HMAC requestState, audit log |

## Extra features (justified)

| Feature | Justification |
|---|---|
| Reorder alerts via Events | Clients asked for push notifications when stock drops below reorder point |
| Bulk import via Queues | Distributors import hundreds of products at once from supplier CSVs |
| Low-stock Workflow | Multi-step reorder approval: generate PO → manager approves → send to supplier |
| Stripe billing | Stockroom monetises the app: Starter ($49/month), Growth ($149/month) |

## Tenant isolation decision

Shared tables with RLS for all tenants. Enterprise tier not implemented in capstone (scope decision: added Queues instead, which delivers more value for small distributors than dedicated databases).

## Milestone defence — Step 21

Explained `record_movement` tool end to end: input validation with Zod, tenant context from token, RLS enforcement in Neon, Durable Object rate limit check, audit log entry, and the elicitation confirmation flow for large movements (> 100 units).
