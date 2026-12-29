# Step 16 Notes

Live `/mcp` URL: https://learn-mcp-step-16.aiworkerss.workers.dev/mcp

## What I built

Hardened the server against the OWASP MCP Top 10 and the threats specific to agentic systems: prompt injection, token leakage, over-privileged tools, and confirmation bypasses.

## Threat model and mitigations

| Threat | Mitigation |
|---|---|
| Prompt injection in tool output | Strip / escape user-controlled strings before returning them |
| Token leakage | Secrets in `wrangler secret put` only; never in code or logs |
| Over-privileged tools | `readOnlyHint` and `destructiveHint` set correctly on all tools |
| Elicitation bypass | `requestState` HMAC-sealed, bound to `orgId`, `userId`, tool, args, expiry |
| Replay attack on confirmation | `requestState` includes a nonce and 5-minute expiry |
| Audit gaps | Every write tool logs `orgId`, `userId`, `tool`, `args` to Workers Logs |

## Elicitation design

Destructive tools (delete, bulk import, confirm order) use the stateless `input_required` pattern:
1. First call returns `input_required` with a sealed `requestState` and a confirmation form.
2. Second call with the signed state proceeds only if HMAC and expiry check pass.
3. A retry from a different user or company is refused.

## Key learnings

- Treat every string from tool input or external data as potentially adversarial.
- The `requestState` HMAC must bind company, user, tool name, arguments and expiry — missing any one allows a bypass.
- Least privilege: the Neon connector role has no `BYPASSRLS`, no `CREATE`, no `DROP`.
- Audit logs say who did what, when, for which company — not just that an action occurred.
