# Step 03 Notes

Live `/mcp` URL: https://learn-mcp-step-03.aiworkerss.workers.dev/mcp

## Tool, resource or prompt?

| Feature | Type | Why |
|---|---|---|
| `list_notes` | Tool | Model decides when to call it (before creating a note) |
| `get_note` | Tool | Model decides when to fetch a note by ID |
| `create_note` | Tool | Model executes this on user request |
| `delete_note` | Tool | Model executes this on user request |
| `note://index` | Resource | User/host attaches it to see all note URIs |
| `note://{id}` | Resource | User attaches a specific note as context |
| `summarize_notes` | Prompt | User picks this template to trigger a summary |

## Key learnings

- Tools are controlled by the model, resources by the user/host, prompts by the user.
- Resources are useful for reference data the user wants to attach to the conversation.
- Prompts are templates a person picks — but step 10 shows the modern replacement: skills over MCP.
- `note://{id}` uses a URI template (RFC 6570) so the host can expand it with any note ID.
