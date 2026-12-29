# Step 06 Notes

Live `/mcp` URL: https://learn-mcp-step-06.aiworkerss.workers.dev/mcp

## What I built

Upgraded the Neon connection to production-grade with Hyperdrive, added write tools with transactions, and enforced row-level security (RLS) on every business table.

## Production changes

| Feature | Implementation |
|---|---|
| Connection pooling | Cloudflare Hyperdrive — pools connections, caches query results at the edge |
| Write tools | `create_customer`, `create_order` — wrapped in transactions |
| Row-level security | `USING (org_id = current_setting('app.tenant_id', true)::uuid)` on every table |
| Tenant set per transaction | `set_config('app.tenant_id', $1, true)` called once per transaction through a helper |
| Connector role | No `BYPASSRLS` — enforced at Postgres level |

## Key learnings

- Hyperdrive caching is turned OFF for business data (each tenant's data is private, shared cache would leak it).
- RLS `WITH CHECK` prevents inserts and updates to wrong-tenant rows, not just reads.
- Transactions wrap multi-statement writes to keep data consistent.
- Paginated tools return a `cursor` so the model can fetch the next page.
- The connector role never has `BYPASSRLS` — the application can't bypass security even if compromised.
