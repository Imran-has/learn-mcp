# Step 14 Notes

Live `/mcp` URL: https://learn-mcp-step-14.aiworkerss.workers.dev/mcp

## What I built

Exposed the step-13 Workflow as an MCP Task, so the model can start long-running work, check progress, and receive a notification when it completes — without polling.

## MCP Tasks design

| Concept | Implementation |
|---|---|
| Task start | `start_sales_report` returns a `taskId` via the Tasks extension |
| Progress updates | Workflow sends `task.progress` events as each step completes |
| Completion | Workflow sends `task.complete` with the report URL |
| Status check | `check_report_status` queries the Workflow run by task ID |
| Tenant scope | Task ID prefixed with `org:<orgId>:` |

## Key learnings

- MCP Tasks let the model start work and come back to it — the client notifies when done.
- Tasks are backed by Cloudflare Workflows for durability — the job survives a Worker restart.
- The task ID maps 1:1 to a Workflow run ID, stored in KV for lookup.
- Progress and completion events use the standard Tasks extension protocol.
- Client support is still rolling out — the step falls back gracefully to polling for clients without Tasks support.
