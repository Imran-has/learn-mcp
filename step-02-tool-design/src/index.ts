import { createMcpHandler } from "agents/mcp/server";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

// Env type — KV namespace bound in wrangler.jsonc
export interface Env {
  NOTES: KVNamespace;
}

// Notes are stored in KV as JSON strings, keyed by note id.
// Memory would fail in production: Cloudflare may run many copies of this Worker,
// and each copy has its own isolated memory. A note written to memory in copy A
// is invisible to copy B. Workers KV is a shared store every copy can read.

// We create the handler inside the Worker's fetch so the factory closes over
// the per-request env (the agents handler ignores the env argument).
function makeHandler(env: Env) {
  return createMcpHandler(
    () => {
    const server = new McpServer({
      name: "learn-mcp-step-02",
      version: "0.0.1",
    });

    // ── list_notes ────────────────────────────────────────────────────────────
    server.tool(
      "list_notes",
      // Description is a prompt: tell the model WHEN to call this.
      "List all saved account notes for the sales team. Call this before creating a note to avoid duplicates, or when the user asks what notes exist.",
      {},
      {
        // read-only: does not change any data
        readOnlyHint: true,
        openWorldHint: false,
      },
      async () => {
        const list = await env.NOTES.list();
        const ids = list.keys.map((k) => k.name);

        return {
          content: [
            {
              type: "text",
              text: ids.length === 0
                ? "No notes found."
                : `Found ${ids.length} note(s): ${ids.join(", ")}`,
            },
          ],
          structuredContent: { ids },
        };
      }
    );

    // ── get_note ──────────────────────────────────────────────────────────────
    server.tool(
      "get_note",
      "Retrieve the full text of a single account note by its ID. Use list_notes first if you don't know the ID.",
      {
        id: z
          .string()
          .min(1)
          .max(64)
          .regex(/^[a-z0-9_-]+$/, "ID must be lowercase letters, numbers, hyphens or underscores")
          .describe("The note ID, e.g. 'karachi-foods-2026-12-06'"),
      },
      {
        readOnlyHint: true,
        openWorldHint: false,
      },
      async ({ id }) => {
        const value = await env.NOTES.get(id);

        if (value === null) {
          return {
            content: [
              {
                type: "text",
                text: `Note '${id}' not found. Use list_notes to see available IDs.`,
              },
            ],
            isError: true,
          };
        }

        const note = JSON.parse(value) as { id: string; text: string; createdAt: string };

        return {
          content: [{ type: "text", text: `Note '${id}': ${note.text}` }],
          structuredContent: note,
        };
      }
    );

    // ── create_note ───────────────────────────────────────────────────────────
    server.tool(
      "create_note",
      "Save a new account note for a sales rep (e.g. 'called Ali at Karachi Foods, wants a price list on Friday'). The ID must be unique — call list_notes first if unsure. Notes are stored permanently in Workers KV.",
      {
        id: z
          .string()
          .min(1)
          .max(64)
          .regex(/^[a-z0-9_-]+$/, "ID must be lowercase letters, numbers, hyphens or underscores")
          .describe("A short unique ID for the note, e.g. 'karachi-foods-2026-12-06'"),
        text: z
          .string()
          .min(1)
          .max(1000)
          .describe("The note text, up to 1000 characters"),
      },
      {
        // creates data — not read-only, not destructive (no deletion)
        readOnlyHint: false,
        destructiveHint: false,
        openWorldHint: false,
      },
      async ({ id, text }) => {
        // Check for duplicate before writing
        const existing = await env.NOTES.get(id);
        if (existing !== null) {
          return {
            content: [
              {
                type: "text",
                text: `A note with ID '${id}' already exists. Use a different ID or delete the existing note first.`,
              },
            ],
            isError: true,
          };
        }

        const note = { id, text, createdAt: new Date().toISOString() };
        await env.NOTES.put(id, JSON.stringify(note));

        return {
          content: [{ type: "text", text: `Note '${id}' saved.` }],
          structuredContent: note,
        };
      }
    );

    // ── delete_note ───────────────────────────────────────────────────────────
    server.tool(
      "delete_note",
      "Permanently delete a saved account note by its ID. This cannot be undone. Use list_notes to confirm the ID before calling this.",
      {
        id: z
          .string()
          .min(1)
          .max(64)
          .regex(/^[a-z0-9_-]+$/, "ID must be lowercase letters, numbers, hyphens or underscores")
          .describe("The note ID to delete"),
      },
      {
        // deletes data permanently — mark as destructive so hosts can confirm
        readOnlyHint: false,
        destructiveHint: true,
        openWorldHint: false,
      },
      async ({ id }) => {
        const existing = await env.NOTES.get(id);
        if (existing === null) {
          return {
            content: [
              {
                type: "text",
                text: `Note '${id}' not found. Use list_notes to see available IDs.`,
              },
            ],
            isError: true,
          };
        }

        await env.NOTES.delete(id);

        return {
          content: [{ type: "text", text: `Note '${id}' deleted.` }],
          structuredContent: { id, deleted: true },
        };
      }
    );

    return server;
  }
  );
}

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext) {
    return makeHandler(env)(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
