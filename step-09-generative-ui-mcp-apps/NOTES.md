# Step 09 Notes

Live `/mcp` URL: https://learn-mcp-step-09.aiworkerss.workers.dev/mcp

## What I built

Added React widgets served as `ui://` resources via the MCP Apps extension. The model decides at runtime which widget to show based on user intent.

## Widgets built

| Widget | Resource URI | Purpose |
|---|---|---|
| Order card | `ui://order-card` | Shows a single order with line items |
| Customer list | `ui://customer-list` | Paginated list of customers with search |
| Sales dashboard | `ui://sales-summary` | KPIs: revenue, orders, top products |

## Key learnings

- MCP Apps widgets are React components bundled into self-contained `ui://` resources.
- The host (Claude) renders the widget inside a sandboxed iframe — no DOM access to the parent page.
- Widgets must respect host theming (CSS variables for colours) and keep payloads small (< 50 KB).
- The model decides which widget to surface based on the user's question — this is generative UI.
- `@modelcontextprotocol/ext-apps` is the standard SDK; no client-specific APIs are used.

## Design decisions

- Kept widget payloads under 20 KB by paginating data server-side before passing it to the widget.
- Used host CSS variables (`--mcp-bg`, `--mcp-text`) for theming instead of hard-coded colours.
- Each widget is a separate bundle so the host only loads what it needs.
