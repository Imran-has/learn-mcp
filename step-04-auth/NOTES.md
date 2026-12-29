# Step 04 Notes

Live `/mcp` URL: https://learn-mcp-step-04.aiworkerss.workers.dev/mcp

## What I built

Added OAuth authorization with Better Auth and Cloudflare D1. Every tool call now knows who is calling, what company they belong to, and what role they have.

## Auth design decisions

| Decision | Choice | Reason |
|---|---|---|
| Auth library | Better Auth | Open-source, supports SSO via `@better-auth/sso`, organization plugin for multi-tenant roles |
| Auth database | Cloudflare D1 | SQLite at the edge, low latency, managed by Wrangler migrations |
| Transport | OAuth 2.0 | Standard, supported by Claude and ChatGPT |
| Tenant model | Organization plugin | Companies are organizations; users have roles (admin/member) within them |

## Key learnings

- Better Auth's organization plugin maps companies to tenants with built-in role support.
- D1 is used only for auth data; business data stays in Neon from step 5 onward.
- Every authenticated request carries `userId`, `orgId`, and `role` — these flow through every tool from here on.
- Notes are now scoped per user (KV key prefix `org:<orgId>:user:<userId>:note:<id>`).
- Never pass company or user IDs as tool input — they come only from the verified token.
