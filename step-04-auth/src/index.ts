import { createMcpHandler } from "agents/mcp/server";
import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Variables } from "@modelcontextprotocol/sdk/shared/uriTemplate.js";
import { z } from "zod";
import {
  signToken,
  verifyToken,
  extractBearer,
  hashPassword,
  newId,
  type AuthEnv,
  type JwtClaims,
} from "./auth.js";

export interface Env extends AuthEnv {
  NOTES: KVNamespace;
}

// ── Auth helpers ──────────────────────────────────────────────────────────────

/** JSON response shorthand */
function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/**
 * Validate the Bearer token and re-check the user's current role in D1.
 * Returns null if the token is missing, invalid, or the membership was revoked.
 *
 * The company (orgId) comes from the verified token — the user chose it at sign-in.
 * Role is re-read from the database on every request so a demotion takes effect immediately.
 */
async function resolveCaller(request: Request, env: Env): Promise<JwtClaims | null> {
  const token = extractBearer(request);
  if (!token) return null;

  const claims = await verifyToken(token, env.BETTER_AUTH_SECRET);
  if (!claims) return null;

  // Re-check current role from DB — a removal or demotion must take effect now.
  const row = await env.stockroom_auth_db
    .prepare(
      `SELECT m.role FROM member m
       WHERE m.userId = ? AND m.organizationId = ?`
    )
    .bind(claims.sub, claims.orgId)
    .first<{ role: string }>();

  if (!row) return null; // membership revoked

  return { ...claims, role: row.role };
}

/** 401 response with discovery hint so MCP clients know where to sign in. */
function unauthorizedResponse(env: Env): Response {
  return new Response(JSON.stringify({ error: "unauthorized" }), {
    status: 401,
    headers: {
      "Content-Type": "application/json",
      "WWW-Authenticate": `Bearer realm="${env.BETTER_AUTH_URL}"`,
    },
  });
}

// ── KV key helpers ────────────────────────────────────────────────────────────
// Every KV key is scoped to a company and user — no cross-tenant leaks.

function noteKey(orgId: string, userId: string, noteId: string): string {
  return `org:${orgId}:user:${userId}:note:${noteId}`;
}
function notePrefix(orgId: string, userId: string): string {
  return `org:${orgId}:user:${userId}:note:`;
}

// ── Sign-up handler ───────────────────────────────────────────────────────────

async function handleSignup(request: Request, env: Env): Promise<Response> {
  let body: { email?: string; password?: string; name?: string };
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid JSON" }, 400);
  }

  const { email, password, name } = body;
  if (!email || !password || !name) {
    return json({ error: "email, password and name are required" }, 400);
  }
  if (password.length < 8) {
    return json({ error: "password must be at least 8 characters" }, 400);
  }

  // Check for duplicate email
  const existing = await env.stockroom_auth_db
    .prepare(`SELECT id FROM "user" WHERE email = ?`)
    .bind(email.toLowerCase())
    .first();
  if (existing) return json({ error: "Email already registered" }, 409);

  // Create user
  const userId = newId();
  const salt = newId();
  const passwordHash = await hashPassword(password, salt);
  // Store salt+hash together so we can verify later
  const storedHash = `${salt}:${passwordHash}`;
  const now = Date.now();

  await env.stockroom_auth_db
    .prepare(
      `INSERT INTO "user" (id, email, passwordHash, name, createdAt) VALUES (?, ?, ?, ?, ?)`
    )
    .bind(userId, email.toLowerCase(), storedHash, name, now)
    .run();

  // Create a personal organization for the user (they are the admin)
  const orgId = newId();
  const slug = `personal-${userId.slice(0, 8)}`;
  await env.stockroom_auth_db
    .prepare(
      `INSERT INTO "organization" (id, name, slug, createdAt) VALUES (?, ?, ?, ?)`
    )
    .bind(orgId, `${name}'s Company`, slug, now)
    .run();

  // Add user as admin of their personal org
  await env.stockroom_auth_db
    .prepare(
      `INSERT INTO "member" (id, userId, organizationId, role, createdAt) VALUES (?, ?, ?, ?, ?)`
    )
    .bind(newId(), userId, orgId, "admin", now)
    .run();

  return json({ message: "Account created. Use /auth/signin to get a token.", userId, orgId });
}

// ── Sign-in handler ───────────────────────────────────────────────────────────

async function handleSignin(request: Request, env: Env): Promise<Response> {
  let body: { email?: string; password?: string; orgId?: string };
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid JSON" }, 400);
  }

  const { email, password } = body;
  if (!email || !password) {
    return json({ error: "email and password are required" }, 400);
  }

  // Look up user
  const user = await env.stockroom_auth_db
    .prepare(`SELECT id, passwordHash, name FROM "user" WHERE email = ?`)
    .bind(email.toLowerCase())
    .first<{ id: string; passwordHash: string; name: string }>();
  if (!user) return json({ error: "Invalid email or password" }, 401);

  // Verify password
  const [salt, storedHash] = user.passwordHash.split(":");
  const hash = await hashPassword(password, salt);
  if (hash !== storedHash) return json({ error: "Invalid email or password" }, 401);

  // Find the user's organization (use the one supplied, or the first one)
  let orgId = body.orgId;
  let role: string;

  if (orgId) {
    const membership = await env.stockroom_auth_db
      .prepare(`SELECT role FROM "member" WHERE userId = ? AND organizationId = ?`)
      .bind(user.id, orgId)
      .first<{ role: string }>();
    if (!membership) return json({ error: "Not a member of that organization" }, 403);
    role = membership.role;
  } else {
    // Pick the first organization this user belongs to
    const membership = await env.stockroom_auth_db
      .prepare(
        `SELECT m.organizationId, m.role FROM "member" m WHERE m.userId = ? LIMIT 1`
      )
      .bind(user.id)
      .first<{ organizationId: string; role: string }>();
    if (!membership) return json({ error: "User has no organization" }, 500);
    orgId = membership.organizationId;
    role = membership.role;
  }

  const token = await signToken(
    { sub: user.id, orgId, role, email: email.toLowerCase() },
    env.BETTER_AUTH_SECRET
  );

  return json({ token, userId: user.id, orgId, role });
}

// ── MCP handler factory ───────────────────────────────────────────────────────

function makeMcpHandler(env: Env, caller: JwtClaims) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return createMcpHandler((() => {
    const server = new McpServer({
      name: "learn-mcp-step-04",
      version: "0.0.1",
    });

    // ── TOOLS ───────────────────────────────────────────────────────────────

    server.tool(
      "list_notes",
      "List all saved account notes for the signed-in user. Call this before creating a note to avoid duplicates.",
      {},
      { readOnlyHint: true, openWorldHint: false },
      async () => {
        const prefix = notePrefix(caller.orgId, caller.sub);
        const list = await env.NOTES.list({ prefix });
        const ids = list.keys.map((k) => k.name.slice(prefix.length));
        return {
          content: [{ type: "text", text: ids.length === 0 ? "No notes found." : `Found ${ids.length} note(s): ${ids.join(", ")}` }],
          structuredContent: { ids },
        };
      }
    );

    server.tool(
      "get_note",
      "Retrieve the full text of a single account note by its ID. Use list_notes first if you don't know the ID.",
      {
        id: z.string().min(1).max(64)
          .regex(/^[a-z0-9_-]+$/)
          .describe("The note ID, e.g. 'karachi-foods-2026-12-06'"),
      },
      { readOnlyHint: true, openWorldHint: false },
      async ({ id }) => {
        const value = await env.NOTES.get(noteKey(caller.orgId, caller.sub, id));
        if (value === null) return { content: [{ type: "text", text: `Note '${id}' not found.` }], isError: true };
        const note = JSON.parse(value) as { id: string; text: string; createdAt: string };
        return { content: [{ type: "text", text: `Note '${id}': ${note.text}` }], structuredContent: note };
      }
    );

    server.tool(
      "create_note",
      "Save a new account note for the signed-in user. The ID must be unique — call list_notes first if unsure.",
      {
        id: z.string().min(1).max(64).regex(/^[a-z0-9_-]+$/).describe("Short unique ID, e.g. 'karachi-foods-2026-12-06'"),
        text: z.string().min(1).max(1000).describe("The note text, up to 1000 characters"),
      },
      { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      async ({ id, text }) => {
        const key = noteKey(caller.orgId, caller.sub, id);
        if (await env.NOTES.get(key) !== null) {
          return { content: [{ type: "text", text: `Note '${id}' already exists.` }], isError: true };
        }
        const note = { id, text, createdAt: new Date().toISOString() };
        await env.NOTES.put(key, JSON.stringify(note));
        return { content: [{ type: "text", text: `Note '${id}' saved.` }], structuredContent: note };
      }
    );

    server.tool(
      "delete_note",
      "Permanently delete a saved account note by its ID. This cannot be undone.",
      {
        id: z.string().min(1).max(64).regex(/^[a-z0-9_-]+$/).describe("The note ID to delete"),
      },
      { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
      async ({ id }) => {
        const key = noteKey(caller.orgId, caller.sub, id);
        if (await env.NOTES.get(key) === null) {
          return { content: [{ type: "text", text: `Note '${id}' not found.` }], isError: true };
        }
        await env.NOTES.delete(key);
        return { content: [{ type: "text", text: `Note '${id}' deleted.` }], structuredContent: { id, deleted: true } };
      }
    );

    // Admin-only tool — demonstrates role-based access control
    server.tool(
      "list_company_members",
      "List all members of the signed-in user's company. Only admins may call this.",
      {},
      { readOnlyHint: true, openWorldHint: false },
      async () => {
        if (caller.role !== "admin") {
          return { content: [{ type: "text", text: "403 Forbidden: only company admins can list members." }], isError: true };
        }
        const rows = await env.stockroom_auth_db
          .prepare(
            `SELECT u.email, u.name, m.role FROM "member" m
             JOIN "user" u ON u.id = m.userId
             WHERE m.organizationId = ?`
          )
          .bind(caller.orgId)
          .all<{ email: string; name: string; role: string }>();
        const members = rows.results ?? [];
        return {
          content: [{ type: "text", text: `${members.length} member(s) in your company.` }],
          structuredContent: { orgId: caller.orgId, members },
        };
      }
    );

    // ── RESOURCES ────────────────────────────────────────────────────────────

    server.resource(
      "notes-index",
      "note://index",
      { description: "Lists all note URIs for the signed-in user.", mimeType: "application/json" },
      async () => {
        const prefix = notePrefix(caller.orgId, caller.sub);
        const list = await env.NOTES.list({ prefix });
        const uris = list.keys.map((k) => `note://${k.name.slice(prefix.length)}`);
        return { contents: [{ uri: "note://index", mimeType: "application/json", text: JSON.stringify({ uris }, null, 2) }] };
      }
    );

    server.resource(
      "note",
      new ResourceTemplate("note://{id}", { list: undefined }),
      { description: "A single sales note, addressed by its ID.", mimeType: "text/plain" },
      async (uri: URL, variables: Variables) => {
        const rawId = variables.id;
        const noteId = Array.isArray(rawId) ? rawId[0] : rawId;
        const value = await env.NOTES.get(noteKey(caller.orgId, caller.sub, noteId));
        if (value === null) return { contents: [{ uri: uri.href, mimeType: "text/plain", text: `Note '${noteId}' not found.` }] };
        const note = JSON.parse(value) as { id: string; text: string; createdAt: string };
        return { contents: [{ uri: uri.href, mimeType: "text/plain", text: `[${note.id}] ${note.text}\n(saved ${note.createdAt})` }] };
      }
    );

    // ── PROMPTS ──────────────────────────────────────────────────────────────

    server.prompt(
      "summarize_notes",
      "Prepare a summary of all saved account notes for the signed-in user.",
      { tag: z.string().optional().describe("Optional tag to filter notes by. Leave blank to summarize all.") },
      async ({ tag }) => {
        const instruction = tag
          ? `List all account notes tagged '${tag}' and write a concise summary, grouped by account.`
          : "List all account notes and write a concise summary, grouped by account. Highlight action items.";
        return { messages: [{ role: "user", content: { type: "text", text: instruction } }] };
      }
    );

    return server;
  }) as any);
}

// ── Main fetch handler ────────────────────────────────────────────────────────

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    // Auth routes — no token needed
    if (url.pathname === "/auth/signup" && request.method === "POST") {
      return handleSignup(request, env);
    }
    if (url.pathname === "/auth/signin" && request.method === "POST") {
      return handleSignin(request, env);
    }

    // Protected MCP endpoint
    if (url.pathname === "/mcp" || url.pathname.startsWith("/mcp/")) {
      const caller = await resolveCaller(request, env);
      if (!caller) return unauthorizedResponse(env);
      return makeMcpHandler(env, caller)(request, env, ctx);
    }

    // Health check
    if (url.pathname === "/") {
      return new Response("Stockroom MCP step-04 — sign in at POST /auth/signin", { status: 200 });
    }

    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
