# Step 12 Notes

Live `/mcp` URL: https://learn-mcp-step-12.aiworkerss.workers.dev/mcp

## What I built

Added background bulk imports using Cloudflare Queues. A tool accepts a CSV of products, enqueues each row, and a queue consumer processes them asynchronously.

## Queue design

| Component | Detail |
|---|---|
| Queue | `stockroom-import-queue` bound in `wrangler.jsonc` |
| Producer tool | `bulk_import_products` — enqueues one message per CSV row |
| Consumer | `queue` export — processes each row, writes to Neon |
| Dead-letter queue | `stockroom-import-dlq` — repeated failures land here |
| Idempotency | Each message carries a `rowHash`; duplicate inserts are ignored via `ON CONFLICT DO NOTHING` |
| Tenant envelope | Every message carries `orgId`, `userId`, `requestId` |

## Key learnings

- Queue delivery is at-least-once — every consumer write must be idempotent.
- The dead-letter queue captures messages that fail more than 3 times for manual review.
- Every queue message carries the tenant envelope (`orgId`, `userId`, `requestId`).
- The consumer re-checks the user's current role before writing — the user may have been removed since the job was enqueued.
- Background work never trusts the role captured at enqueue time.
