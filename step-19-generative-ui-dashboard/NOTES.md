# Step 19 Notes

Live `/mcp` URL: https://learn-mcp-step-19.aiworkerss.workers.dev/mcp

## What I built

An intent-driven sales dashboard where the model decides which view to show based on what the user asks — no navigation, no menus. The user says "show me this week's sales" and the right widget appears.

## Dashboard widgets

| Widget | Intent trigger | Data source |
|---|---|---|
| Revenue summary | "how are sales", "revenue this week" | Neon: orders aggregate |
| Top products | "best sellers", "top products" | Neon: order_items aggregate |
| Customer activity | "active customers", "who's buying" | Neon: customers + orders join |
| Low stock alert | "stock status", "inventory" | Neon: products where qty < 10 |
| Order details | "show order #X" | Neon: order + line items |

## Generative UI design decisions

- The model calls the right tool based on natural language — no routing logic in the UI.
- Each widget is a self-contained React component with its own data fetch.
- Widgets receive pre-fetched data from the tool call — no client-side API calls.
- The dashboard adapts to screen size using CSS grid with host CSS variables.
- All data is scoped to the authenticated user's company via RLS.

## Key learnings

- Generative UI replaces navigation: the model is the router.
- Keeping widgets self-contained (no shared state) makes them composable.
- Pre-fetching data server-side keeps the widget payload small and avoids CORS issues.
- Host theming variables (`--mcp-bg`, `--mcp-text`) make widgets look native in both light and dark mode.
