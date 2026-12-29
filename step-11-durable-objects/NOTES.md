# Step 11 Notes

Live `/mcp` URL: https://learn-mcp-step-11.aiworkerss.workers.dev/mcp

## What I built

Added per-user draft orders and rate limits using Cloudflare Durable Objects. Each user has one DO named `org:<orgId>:user:<userId>` that holds their current draft and their write-tool call count.

## Durable Objects used

| DO class | Name pattern | Stores |
|---|---|---|
| `DraftOrderDO` | `org:<orgId>:user:<userId>:draft` | Current draft order (line items, notes) |
| `RateLimitDO` | `org:<orgId>:user:<userId>:rl` | Write tool call count + window start time |

## Tools added

| Tool | Description |
|---|---|
| `add_to_draft` | Adds a product to the user's draft order |
| `view_draft` | Returns the current draft |
| `clear_draft` | Clears the draft |
| `confirm_draft` | Converts draft to a real order in Neon |

## Key learnings

- Durable Objects are strongly consistent — every request to the same name hits the same object.
- DO names use the tenant helper (`org:<orgId>:user:<userId>`) — never from tool input.
- DOs are defined and bound in the same `wrangler.jsonc` as the `/mcp` Worker.
- Rate limit: if a user exceeds 20 write-tool calls per minute, the tool returns a 429 error.
- DOs are not a business database — Neon is the source of truth; DOs hold transient state only.
