# Step 18 Notes

Live `/mcp` URL: https://learn-mcp-step-18.aiworkerss.workers.dev/mcp

## What I built

Ran a full cross-client test of the production-deployed server on claude.ai, Claude Desktop, and ChatGPT (custom MCP server). Documented every failure and fixed it.

## Cross-client test results

| Client | Connection | Tools | Widgets | Skills | Tasks |
|---|---|---|---|---|---|
| claude.ai | ✓ | ✓ | ✓ | ✓ | ✓ |
| Claude Desktop | ✓ | ✓ | ✓ | ✓ | ✓ |
| ChatGPT | ✓ | ✓ | N/A | N/A | N/A |

## Issues found and fixed

- ChatGPT required `Content-Type: application/json` on all responses — added explicit header.
- Claude Desktop showed a warning on tools with no `description` — added descriptions to two utility tools.
- Widget iframe sandbox required `allow-scripts` — confirmed it was already set in the MCP Apps SDK.

## Key learnings

- Test on all three clients before submitting — behaviour differs, especially for newer extensions.
- ChatGPT connects as a standard MCP server with no extension support — keep standard fallbacks.
- MCP Apps widgets only render in claude.ai and Claude Desktop — not in ChatGPT (expected).
- The `Content-Type` header is required by some clients even when the spec does not mandate it.

## Milestone defence — Step 18

Demonstrated the full flow in claude.ai: sign in, call a write tool, see the elicitation confirmation, confirm the action, see the result widget. Explained the tenant isolation decision for the KV key prefix.
