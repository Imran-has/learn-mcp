# Step 10 Notes

Live `/mcp` URL: https://learn-mcp-step-10.aiworkerss.workers.dev/mcp

## What I built

Added reusable skills over MCP: a shared skill available to all tenants, and a per-company skill scoped to one tenant. Skills are the modern replacement for MCP prompts.

## Skills implemented

| Skill | Scope | Purpose |
|---|---|---|
| `summarise-orders` | Shared (all tenants) | Step-by-step procedure for summarising a customer's order history |
| `custom-report` | Per-company (tenant-scoped) | Company-specific report template for one tenant |

## Tenant isolation for skills

- Shared skills are served to all authenticated users.
- Per-company skills are listed and served only to the matching `orgId`.
- Skill list and read results use `cacheScope: "private"` — no shared cache hands one company's skill to another.

## Key learnings

- Skills over MCP are listed as `ui://skill/<name>` resources; the host pre-loads them into the model's context.
- Skills replace MCP prompts for reusable procedures — prompts are still in the spec but skills are preferred.
- Per-company skills let you offer customised workflows without deploying separate servers.
- `cacheScope: "private"` on tenant-scoped responses is mandatory — shared cache would leak one company's skill to another.

## Milestone defence — Step 10

Explained `summarise-orders` skill end to end: how the host fetches it, how the model follows the steps, and why `cacheScope: "private"` is required for the per-company skill.
