# Step 15 Notes

Live `/mcp` URL: https://learn-mcp-step-15.aiworkerss.workers.dev/mcp

## What I built

Added the MCP Events extension so the server can push real-time notifications to the model — a low-stock alert fires when product inventory drops below a threshold.

## Events design

| Event | Trigger | Payload |
|---|---|---|
| `stockroom.low_stock` | Product quantity < 10 | `{ productId, name, qty, orgId }` |
| `stockroom.order_confirmed` | Draft order confirmed | `{ orderId, total, orgId }` |

## Tools added

| Tool | Description |
|---|---|
| `subscribe_low_stock` | Subscribes the current session to low-stock alerts |
| `unsubscribe_low_stock` | Removes the subscription |

## Key learnings

- MCP Events let the server push to the model without the model polling.
- Subscriptions are stored in a Durable Object scoped to `org:<orgId>:user:<userId>`.
- Every event payload carries `orgId` — the server never broadcasts across tenants.
- Client support is still rolling out; the step notes which clients support it in the matrix at `modelcontextprotocol.io/extensions/client-matrix`.
- Events are not logged to Neon — they are fire-and-forget notifications.

## Milestone defence — Step 15

Explained the low-stock event end to end: how the subscription is created, how the Durable Object stores it, how the event is dispatched when quantity drops, and why `orgId` is in every payload.
