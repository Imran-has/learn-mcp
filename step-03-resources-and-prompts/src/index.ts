import { createMcpHandler } from "agents/mcp/server";
// McpServer and ResourceTemplate come from the official MCP SDK.
// The agents package re-exports createMcpHandler with its own McpServer type, so the
// factory cast below suppresses the structural mismatch — the two classes are identical
// at runtime (same underlying SDK).
import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Variables } from "@modelcontextprotocol/sdk/shared/uriTemplate.js";
import { z } from "zod";

// Env type — KV namespace bound in wrangler.jsonc
export interface Env {
  NOTES: KVNamespace;
}

// Notes are stored in KV as JSON strings, keyed by note id.
// Memory would fail in production: Cloudflare may run many copies of this Worker,
// and each copy has its own isolated memory. A note written to memory in copy A
// is invisible to copy B. Workers KV is a shared store every copy can read.

function makeHandler(env: Env) {
  // The agents package expects its own McpServer type, but accepts the SDK's McpServer at
  // runtime. The cast suppresses the structural type mismatch between the two packages.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return createMcpHandler((() => {
    const server = new McpServer({
      name: "learn-mcp-step-03",
      version: "0.0.1",
    });

    // ── TOOLS ─────────────────────────────────────────────────────────────────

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

    // ── RESOURCES ─────────────────────────────────────────────────────────────
    // Resources let the user (or host app) attach a note to the conversation
    // without asking the model to call a tool. The model controls tools;
    // the user/app controls resources. That is the key design distinction.

    // Static resource: lists all note URIs so the host can show a picker.
    server.resource(
      "notes-index",
      "note://index",
      {
        description: "Lists all note URIs. Read this resource to see what notes are available to attach.",
        mimeType: "application/json",
      },
      async () => {
        const list = await env.NOTES.list();
        const uris = list.keys.map((k) => `note://${k.name}`);
        return {
          contents: [
            {
              uri: "note://index",
              mimeType: "application/json",
              text: JSON.stringify({ uris }, null, 2),
            },
          ],
        };
      }
    );

    // Resource template: each individual note at note://{id}
    // The URI template follows RFC 6570. The host expands it with a real id
    // when the user picks a note to attach.
    server.resource(
      "note",
      new ResourceTemplate("note://{id}", { list: undefined }),
      {
        description: "A single sales note, addressed by its ID. Attach this to give the model the full note text as context.",
        mimeType: "text/plain",
      },
      async (uri: URL, variables: Variables) => {
        const rawId = variables.id;
        const noteId = Array.isArray(rawId) ? rawId[0] : rawId;

        const value = await env.NOTES.get(noteId);

        if (value === null) {
          // Resources return an error as content rather than throwing,
          // so the host can still display something useful.
          return {
            contents: [
              {
                uri: uri.href,
                mimeType: "text/plain",
                text: `Note '${noteId}' not found.`,
              },
            ],
          };
        }

        const note = JSON.parse(value) as { id: string; text: string; createdAt: string };

        return {
          contents: [
            {
              uri: uri.href,
              mimeType: "text/plain",
              // Plain text is easy for the model to read when attached as context.
              text: `[${note.id}] ${note.text}\n(saved ${note.createdAt})`,
            },
          ],
        };
      }
    );

    // ── PROMPTS ───────────────────────────────────────────────────────────────
    // Prompts are message templates a person picks (often from a slash menu).
    // The user controls prompts; the model controls tools.
    // Note: prompts are still in the MCP spec but rarely used today —
    // step 10 shows the modern replacement: skills served over MCP.
    // We keep one prompt here so you can see how they work and compare.

    server.prompt(
      "summarize_notes",
      "Prepare a summary of all saved account notes, optionally filtered by tag. Use this when a manager asks for a weekly round-up.",
      {
        tag: z
          .string()
          .optional()
          .describe("Optional tag to filter notes by, e.g. 'follow-up'. Leave blank to summarize all notes."),
      },
      async ({ tag }) => {
        // We build a message that tells the model what to do.
        // The model will call list_notes and get_note itself to fetch the data.
        const instruction = tag
          ? `List all account notes tagged '${tag}' and write a concise summary of each, grouped by account. If no notes match the tag, say so.`
          : "List all account notes and write a concise summary of each, grouped by account. Highlight any action items or follow-ups.";

        return {
          messages: [
            {
              role: "user",
              content: {
                type: "text",
                text: instruction,
              },
            },
          ],
        };
      }
    );

    return server;
  }) as any); // cast: agents expects @modelcontextprotocol/server's McpServer, SDK's is compatible at runtime
}

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext) {
    return makeHandler(env)(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
