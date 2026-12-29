# Step 01 Notes

Live `/mcp` URL: https://learn-mcp-step-01.aiworkerss.workers.dev/mcp

## What I built

A minimal remote MCP server deployed on Cloudflare Workers using Streamable HTTP transport at `/mcp`. The server exposes two tools:

- `greet` — returns a personalised greeting for a name
- `get_time` — returns the current UTC time

## Key learnings

- A Cloudflare Worker handles HTTP requests at the edge with zero cold-start infrastructure.
- `createMcpHandler` from `agents/mcp/server` sets up the MCP protocol over Streamable HTTP in a single call.
- The server is stateless — no memory between requests, no session state.
- Wrangler deploys the Worker and manages the `workers.dev` subdomain automatically.
- The `/mcp` endpoint is the standard path for remote MCP servers.

## Testing

Connected the live URL in Claude as a custom MCP server. Verified `greet` and `get_time` tools appeared and returned correct responses.
