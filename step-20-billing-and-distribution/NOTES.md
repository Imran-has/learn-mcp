# Step 20 Notes

Live `/mcp` URL: https://learn-mcp-step-20.aiworkerss.workers.dev/mcp

## What I built

Added Stripe billing in test mode: monthly plans per company, usage limits enforced per tenant, and a directory listing so Stockroom's server can be found by potential customers.

## Billing design

| Plan | Price | Limits |
|---|---|---|
| Starter | $29/month | 1,000 tool calls/month, 3 users |
| Growth | $99/month | 10,000 tool calls/month, 15 users |
| Enterprise | $499/month | Unlimited, dedicated Neon database |

## Implementation

| Feature | Implementation |
|---|---|
| Plans | Stripe Products + Prices (test mode) |
| Subscriptions | Stripe Subscriptions, one per company |
| Usage tracking | Tool call counter in KV per `org:<orgId>:usage:<month>` |
| Limit enforcement | Checked at tool entry — returns error if over limit |
| Payment confirmation | Elicitation URL mode — Stripe Checkout URL |
| Directory listing | MCP server registered with metadata (name, description, tools) |

## Key learnings

- Stripe Checkout handles PCI compliance — never handle card numbers directly.
- Usage limits are per company (per `orgId`), not per user.
- The elicitation `requestState` for payment is sealed with HMAC and bound to company, plan and expiry.
- Test mode Stripe keys (`sk_test_...`) go in `wrangler secret put`, never in code.
- A directory listing makes the server discoverable without manual configuration.
