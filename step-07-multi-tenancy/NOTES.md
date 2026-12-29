# Step 07 Notes

Live `/mcp` URL: https://learn-mcp-step-07.aiworkerss.workers.dev/mcp

## What I built

Made multi-tenancy a first-class architectural pattern: one tenant context per request, tenant-scoped helpers for all key naming, and a cross-tenant test suite that must always pass.

## Architecture decisions

| Decision | Choice | Reason |
|---|---|---|
| Tenant isolation | Shared tables + RLS (default) | Cost-effective for most tenants |
| Enterprise tier | Dedicated Neon database | Stronger isolation for large customers |
| Tenant context | Resolved once per request from token | No switch-company tool, no tenant ID in tool input |
| Membership re-check | On every request | Removal/demotion takes effect immediately |
| Key naming | `org:<orgId>:...` prefix everywhere | KV, DO names, cache keys all scoped to company |

## Cross-tenant isolation test results

- Tenant A's data not visible to Tenant B ✓
- RLS blocks cross-tenant reads at Postgres level ✓
- KV keys prefixed with `org:<orgId>:` prevent namespace collision ✓
- Role removal revoked access on the next request ✓

## Key learnings

- The company comes only from the verified OAuth token — the user chose it at sign-in.
- Tenant helpers (`tenantKvKey`, `tenantDoName`) are reused in every later step.
- A cross-tenant leak fails the step outright in the rubric — isolation is non-negotiable.
