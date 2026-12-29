# Step 17 Notes

Live `/mcp` URL: https://learn-mcp-step-17.aiworkerss.workers.dev/mcp

## What I built

Added a full test suite running in the Workers runtime (Vitest + `@cloudflare/vitest-pool-workers`), an automated eval script through the Claude API's MCP connector, and OpenTelemetry traces.

## Test coverage

| Suite | Tests | What it covers |
|---|---|---|
| Unit | 18 | Tool input validation, schema checks, error messages |
| Integration | 12 | Full tool calls against a D1 test database |
| Cross-tenant | 6 | Tenant A data not visible to Tenant B |
| Eval | 10 | Retrieval questions against loaded policy docs (step 8) |

## Observability

| Signal | Implementation |
|---|---|
| Traces | OpenTelemetry spans via `@opentelemetry/api`, exported to Cloudflare Logpush |
| Logs | `console.log` structured JSON — picked up by Workers Logs |
| Errors | Caught at tool handler level, logged with `orgId`, `userId`, `tool` |

## Key learnings

- `@cloudflare/vitest-pool-workers` runs tests inside the Workers runtime — no Node.js surprises.
- Eval scripts test the live deployed server over MCP, not mocked responses.
- A retrieval eval failure (< 8/10 pass) fails the build — quality gates matter.
- OpenTelemetry is the standard for traces; don't use the deprecated MCP Logging feature.
- Every error log includes `orgId` and `userId` for debugging tenant-specific issues.
