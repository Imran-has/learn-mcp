# Step 13 Notes

Live `/mcp` URL: https://learn-mcp-step-13.aiworkerss.workers.dev/mcp

## What I built

Added durable multi-step jobs using Cloudflare Workflows. A sales report job runs through ordered steps, waits for manager approval, retries on failure, and can be checked by the model at any time.

## Workflow design

| Step | Action | Retry |
|---|---|---|
| 1 | Pull sales data from Neon | 3× with backoff |
| 2 | Generate report (Workers AI) | 2× |
| 3 | `step.waitForEvent` — wait for manager approval | 24 h timeout |
| 4 | Publish report to KV | 3× |

## Tools added

| Tool | Description |
|---|---|
| `start_sales_report` | Starts a Workflow run, returns a run ID |
| `check_report_status` | Checks the status of a run by ID |
| `approve_report` | Sends the approval event to unblock step 3 |

## Key learnings

- Workflows survive Worker restarts — state is durable, not in-memory.
- `step.sleep` and `step.waitForEvent` let a job wait without holding a Worker connection.
- Each `step.do` has its own retry policy — failures in step 3 don't re-run steps 1 and 2.
- The run ID is returned to the model so it can check status in a later tool call.
- Every Workflow run carries the tenant envelope and re-checks the caller's role before each write step.
