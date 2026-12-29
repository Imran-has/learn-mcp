import { createMcpHandler } from "agents/mcp/server";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { neon, neonConfig } from "@neondatabase/serverless";
// Use fetch-based HTTP transport (required for Cloudflare Workers)
neonConfig.fetchConnectionCache = true;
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
  DATABASE_URL: string;
}

// ── Auth helpers ──────────────────────────────────────────────────────────────

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

async function resolveCaller(request: Request, env: Env): Promise<JwtClaims | null> {
  // Accept token from Bearer header or ?token= query param (for clients that can't set headers)
  const url = new URL(request.url);
  const token = extractBearer(request) ?? url.searchParams.get("token");
  if (!token) return null;

  const claims = await verifyToken(token, env.BETTER_AUTH_SECRET);
  if (!claims) return null;

  const row = await env.stockroom_auth_db
    .prepare(`SELECT m.role FROM member m WHERE m.userId = ? AND m.organizationId = ?`)
    .bind(claims.sub, claims.orgId)
    .first<{ role: string }>();

  if (!row) return null;
  return { ...claims, role: row.role };
}

function unauthorizedResponse(env: Env): Response {
  return new Response(JSON.stringify({ error: "unauthorized" }), {
    status: 401,
    headers: {
      "Content-Type": "application/json",
      "WWW-Authenticate": `Bearer realm="${env.BETTER_AUTH_URL}"`,
    },
  });
}

// ── Sign-up handler ───────────────────────────────────────────────────────────

async function handleSignup(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  let body: { email?: string; password?: string; name?: string };
  try { body = await request.json(); } catch { return json({ error: "Invalid JSON" }, 400); }

  const { email, password, name } = body;
  if (!email || !password || !name) return json({ error: "email, password and name are required" }, 400);
  if (password.length < 8) return json({ error: "password must be at least 8 characters" }, 400);

  const existing = await env.stockroom_auth_db
    .prepare(`SELECT id FROM "user" WHERE email = ?`).bind(email.toLowerCase()).first();
  if (existing) return json({ error: "Email already registered" }, 409);

  const userId = newId();
  const salt = newId();
  const passwordHash = await hashPassword(password, salt);
  const storedHash = `${salt}:${passwordHash}`;
  const now = Date.now();

  await env.stockroom_auth_db
    .prepare(`INSERT INTO "user" (id, email, passwordHash, name, createdAt) VALUES (?, ?, ?, ?, ?)`)
    .bind(userId, email.toLowerCase(), storedHash, name, now).run();

  const orgId = newId();
  const slug = `personal-${userId.slice(0, 8)}`;
  await env.stockroom_auth_db
    .prepare(`INSERT INTO "organization" (id, name, slug, createdAt) VALUES (?, ?, ?, ?)`)
    .bind(orgId, `${name}'s Company`, slug, now).run();

  await env.stockroom_auth_db
    .prepare(`INSERT INTO "member" (id, userId, organizationId, role, createdAt) VALUES (?, ?, ?, ?, ?)`)
    .bind(newId(), userId, orgId, "admin", now).run();

  // Seed sales data after response is sent — don't block signup on Neon
  ctx.waitUntil(seedOrgData(env.DATABASE_URL, orgId));

  return json({ message: "Account created. Use /auth/signin to get a token.", userId, orgId });
}

// ── Sign-in handler ───────────────────────────────────────────────────────────

async function handleSignin(request: Request, env: Env): Promise<Response> {
  let body: { email?: string; password?: string; orgId?: string };
  try { body = await request.json(); } catch { return json({ error: "Invalid JSON" }, 400); }

  const { email, password } = body;
  if (!email || !password) return json({ error: "email and password are required" }, 400);

  const user = await env.stockroom_auth_db
    .prepare(`SELECT id, passwordHash, name FROM "user" WHERE email = ?`)
    .bind(email.toLowerCase()).first<{ id: string; passwordHash: string; name: string }>();
  if (!user) return json({ error: "Invalid email or password" }, 401);

  const [salt, storedHash] = user.passwordHash.split(":");
  const hash = await hashPassword(password, salt);
  if (hash !== storedHash) return json({ error: "Invalid email or password" }, 401);

  let orgId = body.orgId;
  let role: string;

  if (orgId) {
    const membership = await env.stockroom_auth_db
      .prepare(`SELECT role FROM "member" WHERE userId = ? AND organizationId = ?`)
      .bind(user.id, orgId).first<{ role: string }>();
    if (!membership) return json({ error: "Not a member of that organization" }, 403);
    role = membership.role;
  } else {
    const membership = await env.stockroom_auth_db
      .prepare(`SELECT m.organizationId, m.role FROM "member" m WHERE m.userId = ? LIMIT 1`)
      .bind(user.id).first<{ organizationId: string; role: string }>();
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

// ── Seed helper: copy demo data into a new org ────────────────────────────────

async function seedOrgData(databaseUrl: string, orgId: string) {
  const sql = neon(databaseUrl);

  await sql`
    INSERT INTO categories (org_id, category_id, name)
    SELECT ${orgId}, category_id, name FROM categories WHERE org_id = 'demo-org'
    ON CONFLICT DO NOTHING
  `;
  await sql`
    INSERT INTO products (org_id, product_id, name, category_id, list_price)
    SELECT ${orgId}, product_id, name, category_id, list_price FROM products WHERE org_id = 'demo-org'
    ON CONFLICT DO NOTHING
  `;
  await sql`
    INSERT INTO customers (org_id, customer_id, name, email, city)
    SELECT ${orgId}, customer_id, name, email, city FROM customers WHERE org_id = 'demo-org'
    ON CONFLICT DO NOTHING
  `;
  await sql`
    INSERT INTO orders (org_id, order_id, customer_id, order_date)
    SELECT ${orgId}, order_id, customer_id, order_date FROM orders WHERE org_id = 'demo-org'
    ON CONFLICT DO NOTHING
  `;
  await sql`
    INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
    SELECT ${orgId}, order_id, product_id, quantity, unit_price FROM order_items WHERE org_id = 'demo-org'
    ON CONFLICT DO NOTHING
  `;
}

// ── Named business questions — fixed SQL, never from the model ────────────────

const BUSINESS_QUESTIONS = {
  monthly_revenue: `
    SELECT to_char(o.order_date, 'YYYY-MM') AS month,
           SUM(i.quantity * i.unit_price) AS revenue
    FROM orders o JOIN order_items i USING (org_id, order_id)
    WHERE o.org_id = $1
    GROUP BY month ORDER BY month
  `,
  top_products: `
    SELECT p.name, SUM(i.quantity) AS units_sold,
           SUM(i.quantity * i.unit_price) AS revenue
    FROM order_items i JOIN products p USING (org_id, product_id)
    WHERE i.org_id = $1
    GROUP BY p.name ORDER BY revenue DESC LIMIT 5
  `,
  best_customers: `
    SELECT c.name, c.city, COUNT(DISTINCT o.order_id) AS orders,
           SUM(i.quantity * i.unit_price) AS total_spent
    FROM orders o
    JOIN customers c USING (org_id, customer_id)
    JOIN order_items i USING (org_id, order_id)
    WHERE o.org_id = $1
    GROUP BY c.name, c.city ORDER BY total_spent DESC LIMIT 5
  `,
  revenue_by_category: `
    SELECT cat.name AS category, SUM(i.quantity * i.unit_price) AS revenue
    FROM order_items i
    JOIN products p USING (org_id, product_id)
    JOIN categories cat USING (org_id, category_id)
    WHERE i.org_id = $1
    GROUP BY cat.name ORDER BY revenue DESC
  `,
  orders_by_city: `
    SELECT c.city, COUNT(DISTINCT o.order_id) AS orders,
           SUM(i.quantity * i.unit_price) AS revenue
    FROM orders o
    JOIN customers c USING (org_id, customer_id)
    JOIN order_items i USING (org_id, order_id)
    WHERE o.org_id = $1
    GROUP BY c.city ORDER BY revenue DESC
  `,
  average_order_value: `
    SELECT ROUND(AVG(order_total),2) AS avg_order_value
    FROM (
      SELECT o.order_id, SUM(i.quantity * i.unit_price) AS order_total
      FROM orders o JOIN order_items i USING (org_id, order_id)
      WHERE o.org_id = $1
      GROUP BY o.order_id
    ) t
  `,
  product_mix_per_customer: `
    SELECT c.name AS customer, p.name AS product, SUM(i.quantity) AS units
    FROM orders o
    JOIN customers c USING (org_id, customer_id)
    JOIN order_items i USING (org_id, order_id)
    JOIN products p USING (org_id, product_id)
    WHERE o.org_id = $1
    GROUP BY c.name, p.name ORDER BY c.name, units DESC
  `,
  repeat_customers: `
    SELECT c.name, COUNT(DISTINCT o.order_id) AS order_count
    FROM orders o JOIN customers c USING (org_id, customer_id)
    WHERE o.org_id = $1
    GROUP BY c.name HAVING COUNT(DISTINCT o.order_id) > 1
    ORDER BY order_count DESC
  `,
  quarterly_revenue: `
    SELECT to_char(o.order_date, 'YYYY "Q"Q') AS quarter,
           SUM(i.quantity * i.unit_price) AS revenue
    FROM orders o JOIN order_items i USING (org_id, order_id)
    WHERE o.org_id = $1
    GROUP BY quarter ORDER BY quarter
  `,
  low_stock_products: `
    SELECT p.name, SUM(i.quantity) AS total_sold, p.list_price
    FROM order_items i JOIN products p USING (org_id, product_id)
    WHERE i.org_id = $1
    GROUP BY p.name, p.list_price ORDER BY total_sold ASC LIMIT 5
  `,
} as const;

type QuestionKey = keyof typeof BUSINESS_QUESTIONS;

// ── MCP handler factory ───────────────────────────────────────────────────────

function makeMcpHandler(env: Env, caller: JwtClaims) {
  const sql = neon(env.DATABASE_URL);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return createMcpHandler((() => {
    const server = new McpServer({
      name: "learn-mcp-step-07",
      version: "0.0.1",
    });

    server.tool(
      "describe_schema",
      "Return the tables, columns and keys in the sales database for the signed-in user's company. Call this first to understand the data before answering questions.",
      {},
      { readOnlyHint: true, openWorldHint: false },
      async () => {
        const tables = await sql`
          SELECT table_name, column_name, data_type, is_nullable
          FROM information_schema.columns
          WHERE table_schema = 'public'
            AND table_name IN ('categories','products','customers','orders','order_items')
          ORDER BY table_name, ordinal_position
        `;
        const fkeys = await sql`
          SELECT tc.table_name, kcu.column_name,
                 ccu.table_name AS foreign_table, ccu.column_name AS foreign_column
          FROM information_schema.table_constraints tc
          JOIN information_schema.key_column_usage kcu
            ON tc.constraint_name = kcu.constraint_name
          JOIN information_schema.constraint_column_usage ccu
            ON ccu.constraint_name = tc.constraint_name
          WHERE tc.constraint_type = 'FOREIGN KEY'
            AND tc.table_schema = 'public'
          ORDER BY tc.table_name
        `;
        const tableNames = [...new Set((tables as Record<string, unknown>[]).map((r) => r["table_name"] as string))];
        return {
          content: [{ type: "text", text: `Sales schema: ${tableNames.join(", ")}. Each row is scoped to org_id = '${caller.orgId}'.` }],
          structuredContent: { tables, foreignKeys: fkeys },
        };
      }
    );

    server.tool(
      "answer_business_question",
      "Run one of ten named business questions against your company's sales data. Each question runs a fixed, reviewed SQL query — the model cannot inject or modify SQL. Use describe_schema first if unsure which question fits.",
      {
        question: z.enum([
          "monthly_revenue",
          "top_products",
          "best_customers",
          "revenue_by_category",
          "orders_by_city",
          "average_order_value",
          "product_mix_per_customer",
          "repeat_customers",
          "quarterly_revenue",
          "low_stock_products",
        ] as [QuestionKey, ...QuestionKey[]]).describe(
          "Which business question to answer. E.g. 'monthly_revenue' for revenue per month."
        ),
      },
      { readOnlyHint: true, openWorldHint: false },
      async ({ question }) => {
        const rows = (await sql.query(BUSINESS_QUESTIONS[question], [caller.orgId])) as unknown as Record<string, unknown>[];
        const text = rows.length === 0
          ? `No data found for '${question}' in your company.`
          : `${question}: ${rows.length} row(s).`;
        return {
          content: [{ type: "text", text }],
          structuredContent: { question, rows },
        };
      }
    );

    server.tool(
      "compare_designs",
      "Run the same question against the flat (un-normalized) staging table and the normalized tables, then highlight anomalies. Use this to understand why normalization matters.",
      {
        question: z.enum(["monthly_revenue", "top_products", "best_customers"]).describe(
          "Which question to compare. Limited to questions that make sense on the flat table."
        ),
      },
      { readOnlyHint: true, openWorldHint: false },
      async ({ question }) => {
        const flatQueries: Record<string, string> = {
          monthly_revenue: `SELECT to_char(order_date,'YYYY-MM') AS month, SUM(quantity*unit_price) AS revenue FROM staging.flat_sales WHERE org_id=$1 GROUP BY month ORDER BY month`,
          top_products:    `SELECT products AS name, SUM(quantity) AS units_sold, SUM(quantity*unit_price) AS revenue FROM staging.flat_sales WHERE org_id=$1 GROUP BY products ORDER BY revenue DESC LIMIT 5`,
          best_customers:  `SELECT customer_name AS name, customer_city AS city, COUNT(*) AS orders, SUM(quantity*unit_price) AS total_spent FROM staging.flat_sales WHERE org_id=$1 GROUP BY customer_name, customer_city ORDER BY total_spent DESC LIMIT 5`,
        };

        const flatRows = (await sql.query(flatQueries[question], [caller.orgId])) as unknown as Record<string, unknown>[];
        const normRows = (await sql.query(BUSINESS_QUESTIONS[question as QuestionKey], [caller.orgId])) as unknown as Record<string, unknown>[];

        let anomalyNote = "";
        if (question === "best_customers") {
          const cities = await sql`
            SELECT customer_name, array_agg(DISTINCT customer_city) AS cities
            FROM staging.flat_sales WHERE org_id = ${caller.orgId}
            GROUP BY customer_name HAVING COUNT(DISTINCT customer_city) > 1
          `;
          if (cities.length > 0) {
            anomalyNote = `Update anomaly: ${(cities as Record<string, unknown>[]).map((r) => `${r["customer_name"]} has cities ${(r["cities"] as string[]).join(", ")}`).join("; ")}`;
          }
        }

        return {
          content: [{ type: "text", text: `Flat: ${flatRows.length} row(s). Normalized: ${normRows.length} row(s).${anomalyNote ? " " + anomalyNote : ""}` }],
          structuredContent: { question, flat: flatRows, normalized: normRows, anomalyNote },
        };
      }
    );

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
          .prepare(`SELECT u.email, u.name, m.role FROM "member" m JOIN "user" u ON u.id = m.userId WHERE m.organizationId = ?`)
          .bind(caller.orgId).all<{ email: string; name: string; role: string }>();
        const members = rows.results ?? [];
        return {
          content: [{ type: "text", text: `${members.length} member(s) in your company.` }],
          structuredContent: { orgId: caller.orgId, members },
        };
      }
    );

    return server;
  }) as any);
}

// ── Main fetch handler ────────────────────────────────────────────────────────

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/auth/signup" && request.method === "POST") return handleSignup(request, env, ctx);
    if (url.pathname === "/auth/signin" && request.method === "POST") return handleSignin(request, env);

    if (url.pathname === "/mcp" || url.pathname.startsWith("/mcp/")) {
      const caller = await resolveCaller(request, env);
      if (!caller) return unauthorizedResponse(env);
      return makeMcpHandler(env, caller)(request, env, ctx);
    }

    if (url.pathname === "/") {
      return new Response("Stockroom MCP step-05 — sign in at POST /auth/signin", { status: 200 });
    }

    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
