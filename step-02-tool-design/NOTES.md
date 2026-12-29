# Step 02 Notes

Live `/mcp` URL: https://learn-mcp-step-02.aiworkerss.workers.dev/mcp

## What I built

Extended the MCP server with a notes system backed by Cloudflare Workers KV, applying good tool-design principles throughout.

Tools added:
- `create_note` — creates a note with a title and body
- `list_notes` — lists all note titles and IDs
- `get_note` — fetches a single note by ID
- `delete_note` — deletes a note by ID (destructive, annotated correctly)

## Key learnings

- Tool names, descriptions and input schemas are prompts for the model — clarity matters more than brevity.
- `readOnlyHint: true` on `list_notes` / `get_note` lets clients cache and parallelize safely.
- `destructiveHint: true` on `delete_note` signals that the action is irreversible.
- Input schemas use Zod for runtime validation; required fields and length limits are set explicitly.
- Workers KV is the right store for small, read-mostly data that can be up to a minute stale.
- Returning structured content alongside a text summary helps both the model and the user.
