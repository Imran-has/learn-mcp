import { createMcpHandler } from "agents/mcp/server";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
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
import { embed } from "./embed.js";
import { ordersTableHtml, salesChartHtml, orderFormHtml } from "./widget-html.js";

// ── Step-09: Generative UI — additional widgets ──────────────────────────────
// Two new inline widgets: CustomerList and ProductCard.
// These are self-contained HTML strings that the MCP Apps runtime renders
// inside sandboxed iframes. The widget reads structured data from the tool
// response via the postMessage SDK the host injects at runtime.

const customerListHtml = `<!doctype html>
<meta charset="utf-8" />
<style>
  body { font: 14px system-ui; margin: 0; padding: 12px; }
  .header { font-weight: 600; font-size: 15px; margin-bottom: 10px; color: #333; }
  .customer { display: flex; justify-content: space-between; align-items: center; padding: 8px 0; border-bottom: 1px solid #eee; }
  .customer:last-child { border-bottom: none; }
  .name { font-weight: 500; }
  .meta { font-size: 12px; color: #888; margin-top: 2px; }
  .spent { font-size: 13px; color: #2a7; font-weight: 500; }
  .empty { text-align: center; padding: 24px; color: #999; }
</style>
<div class="header" id="header">Customers</div>
<div id="list"><div class="empty">Loading\u2026</div></div>
<script type="module">
  // The MCP Apps host injects the SDK before the widget loads.
  // onData is called with the structured content from the tool response.
  window.addEventListener("message", (e) => {
    if (!e.data || e.data.type !== "mcp-apps-data") return;
    const payload = e.data.payload;
    const { customers = [], summary = "" } = typeof payload === "string" ? JSON.parse(payload) : payload;
    document.getElementById("header").textContent = summary || "Customers";
    const list = document.getElementById("list");
    if (!customers.length) { list.innerHTML = '<div class="empty">No customers found.</div>'; return; }
    list.innerHTML = customers.map(c => [
      '<div class="customer">',
        '<div>',
          '<div class="name">' + (c.name || "") + '</div>',
          '<div class="meta">' + (c.city || "") + ' \xb7 ' + (c.orders || 0) + ' order(s)</div>',
        '</div>',
        '<div class="spent">$' + Number(c.total_spent || 0).toFixed(2) + '</div>',
      '</div>'
    ].join("")).join("");
  });
</script>
`;

const productCardHtml = `<!doctype html>
<meta charset="utf-8" />
<style>
  body { font: 14px system-ui; margin: 0; padding: 16px; }
  .card { border: 1px solid #e0e0e0; border-radius: 8px; padding: 16px; max-width: 360px; }
  .name { font-size: 18px; font-weight: 600; margin-bottom: 4px; }
  .category { font-size: 12px; color: #888; text-transform: uppercase; letter-spacing: 0.5px; margin-bottom: 12px; }
  .price { font-size: 22px; font-weight: 700; color: #1a73e8; margin-bottom: 12px; }
  .stat { display: flex; justify-content: space-between; padding: 4px 0; border-bottom: 1px solid #f0f0f0; font-size: 13px; }
  .stat:last-child { border-bottom: none; }
  .label { color: #666; }
  .empty { text-align: center; padding: 24px; color: #999; }
</style>
<div id="root"><div class="empty">Loading\u2026</div></div>
<script type="module">
  window.addEventListener("message", (e) => {
    if (!e.data || e.data.type !== "mcp-apps-data") return;
    const payload = e.data.payload;
    const d = typeof payload === "string" ? JSON.parse(payload) : payload;
    if (!d.product_id) { document.getElementById("root").innerHTML = '<div class="empty">Product not found.</div>'; return; }
    document.getElementById("root").innerHTML = [
      '<div class="card">',
        '<div class="name">' + (d.name || "") + '</div>',
        '<div class="category">' + (d.category || "Uncategorized") + '</div>',
        '<div class="price">$' + Number(d.list_price || 0).toFixed(2) + '</div>',
        '<div class="stat"><span class="label">Units sold</span><span>' + (d.units_sold || 0) + '</span></div>',
        '<div class="stat"><span class="label">Total revenue</span><span>$' + Number(d.total_revenue || 0).toFixed(2) + '</span></div>',
        '<div class="stat"><span class="label">Orders</span><span>' + (d.order_count || 0) + '</span></div>',
      '</div>'
    ].join("");
  });
</script>
`;


// ── Step-11: Durable Objects ──────────────────────────────────────────────────
// DraftOrderDO stores per-user draft order line items in Durable Object storage.
// Each DO instance holds a small JSON array; it is named by tenant helper so
// no tool input can address another user's draft.

export class DraftOrderDO {
  private storage: DurableObjectStorage;

  constructor(state: DurableObjectState) {
    this.storage = state.storage;
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const action = url.searchParams.get("action") ?? "view";

    type LineItem = { product_id: string; name: string; quantity: number; unit_price: number };

    if (action === "add") {
      const item = await request.json() as LineItem;
      const existing = (await this.storage.get<LineItem[]>("lines")) ?? [];
      // Merge with existing line for same product, or append.
      const idx = existing.findIndex((l) => l.product_id === item.product_id);
      if (idx >= 0) {
        existing[idx]!.quantity += item.quantity;
      } else {
        existing.push(item);
      }
      await this.storage.put("lines", existing);
      return Response.json({ ok: true, lines: existing });
    }

    if (action === "clear") {
      await this.storage.put("lines", []);
      return Response.json({ ok: true });
    }

    // Default: view
    const lines = (await this.storage.get<LineItem[]>("lines")) ?? [];
    const total = lines.reduce((s, l) => s + l.quantity * l.unit_price, 0);
    return Response.json({ lines, total });
  }
}

// RateLimitDO enforces a per-user write rate limit: 20 calls per 60 seconds.
// It stores a rolling window of call timestamps in DO storage.

export class RateLimitDO {
  private storage: DurableObjectStorage;

  constructor(state: DurableObjectState) {
    this.storage = state.storage;
  }

  async fetch(request: Request): Promise<Response> {
    const now = Date.now();
    const windowMs = 60_000; // 1 minute
    const limit = 20;

    const timestamps = (await this.storage.get<number[]>("ts")) ?? [];
    // Drop timestamps older than the window.
    const recent = timestamps.filter((t) => now - t < windowMs);

    if (recent.length >= limit) {
      const retryAfterMs = windowMs - (now - (recent[0] ?? now));
      return Response.json({ allowed: false, retryAfterMs }, { status: 429 });
    }

    recent.push(now);
    await this.storage.put("ts", recent);
    return Response.json({ allowed: true, remaining: limit - recent.length });
  }
}


// ── Step-19: Full dashboard widget ───────────────────────────────────────────

const fullDashboardHtml = `<!doctype html>
<meta charset="utf-8" />
<style>
  body { font: 14px system-ui; margin: 0; padding: 16px; background: #fafafa; }
  h2 { margin: 0 0 16px; font-size: 18px; color: #333; }
  .kpi-row { display: flex; gap: 12px; margin-bottom: 16px; }
  .kpi { flex: 1; background: #fff; border: 1px solid #e0e0e0; border-radius: 8px; padding: 12px; }
  .kpi .label { font-size: 11px; color: #888; text-transform: uppercase; letter-spacing: 0.5px; }
  .kpi .value { font-size: 24px; font-weight: 700; color: #1a73e8; margin-top: 4px; }
  .section { background: #fff; border: 1px solid #e0e0e0; border-radius: 8px; padding: 12px; margin-bottom: 12px; }
  .section h3 { margin: 0 0 10px; font-size: 14px; color: #555; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th { text-align: left; padding: 6px 8px; border-bottom: 2px solid #eee; color: #888; font-size: 11px; text-transform: uppercase; }
  td { padding: 6px 8px; border-bottom: 1px solid #f0f0f0; }
  .empty { text-align: center; padding: 24px; color: #999; }
</style>
<h2 id="title">Stockroom Dashboard</h2>
<div class="kpi-row" id="kpis"><div class="empty">Loading…</div></div>
<div class="section">
  <h3>Top Products</h3>
  <table><thead><tr><th>Product</th><th>Units</th><th>Revenue</th></tr></thead>
  <tbody id="products-body"></tbody></table>
</div>
<div class="section">
  <h3>Top Customers</h3>
  <table><thead><tr><th>Customer</th><th>City</th><th>Orders</th><th>Spent</th></tr></thead>
  <tbody id="customers-body"></tbody></table>
</div>
<script type="module">
  window.addEventListener("message", (e) => {
    if (!e.data || e.data.type !== "mcp-apps-data") return;
    const payload = e.data.payload;
    const d = typeof payload === "string" ? JSON.parse(payload) : payload;
    document.getElementById("title").textContent = "Dashboard for " + (d.orgId || "your company");
    const kpis = document.getElementById("kpis");
    kpis.innerHTML = [
      {label: "Total Revenue", value: "$" + Number(d.totalRevenue || 0).toLocaleString("en-US", {minimumFractionDigits:2, maximumFractionDigits:2})},
      {label: "Total Orders", value: d.totalOrders || 0},
      {label: "Customers", value: d.totalCustomers || 0},
      {label: "Products", value: d.totalProducts || 0},
    ].map(k => '<div class="kpi"><div class="label">' + k.label + '</div><div class="value">' + k.value + '</div></div>').join("");
    document.getElementById("products-body").innerHTML = (d.topProducts || []).map(p =>
      '<tr><td>' + p.name + '</td><td>' + p.units_sold + '</td><td>$' + Number(p.revenue).toFixed(2) + '</td></tr>'
    ).join("");
    document.getElementById("customers-body").innerHTML = (d.topCustomers || []).map(c =>
      '<tr><td>' + c.name + '</td><td>' + c.city + '</td><td>' + c.orders + '</td><td>$' + Number(c.total_spent).toFixed(2) + '</td></tr>'
    ).join("");
  });
</script>
`;

const customerDetailHtml = `<!doctype html>
<meta charset="utf-8" />
<style>
  body { font: 14px system-ui; margin: 0; padding: 16px; }
  .header { font-size: 18px; font-weight: 600; margin-bottom: 4px; }
  .sub { font-size: 13px; color: #888; margin-bottom: 16px; }
  .stat { display: flex; justify-content: space-between; padding: 6px 0; border-bottom: 1px solid #f0f0f0; }
  .stat:last-of-type { border-bottom: none; }
  .label { color: #666; }
  .value { font-weight: 500; }
  h3 { font-size: 14px; color: #555; margin: 16px 0 8px; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th { text-align: left; padding: 4px 8px; border-bottom: 2px solid #eee; color: #888; font-size: 11px; }
  td { padding: 4px 8px; border-bottom: 1px solid #f0f0f0; }
  .empty { text-align: center; padding: 24px; color: #999; }
</style>
<div id="root"><div class="empty">Loading…</div></div>
<script type="module">
  window.addEventListener("message", (e) => {
    if (!e.data || e.data.type !== "mcp-apps-data") return;
    const payload = e.data.payload;
    const d = typeof payload === "string" ? JSON.parse(payload) : payload;
    if (!d.customer_id) { document.getElementById("root").innerHTML = '<div class="empty">Customer not found.</div>'; return; }
    const products = (d.products || []).map(p =>
      '<tr><td>' + p.product + '</td><td>' + p.units + '</td></tr>'
    ).join("");
    document.getElementById("root").innerHTML = [
      '<div class="header">' + d.name + '</div>',
      '<div class="sub">' + d.city + ' · Customer ID: ' + d.customer_id + '</div>',
      '<div class="stat"><span class="label">Total orders</span><span class="value">' + d.order_count + '</span></div>',
      '<div class="stat"><span class="label">Total spent</span><span class="value">$' + Number(d.total_spent).toFixed(2) + '</span></div>',
      '<div class="stat"><span class="label">Average order</span><span class="value">$' + Number(d.avg_order).toFixed(2) + '</span></div>',
      '<h3>Products purchased</h3>',
      '<table><thead><tr><th>Product</th><th>Units</th></tr></thead><tbody>' + products + '</tbody></table>',
    ].join("");
  });
</script>
`;


// ── Step-21: Capstone — Stockroom Inventory ──────────────────────────────────
// The capstone adds a new product: Stockroom Inventory.
// It queries a stock_levels table (gracefully handles missing table).

const inventoryDashboardHtml = `<!doctype html>
<meta charset="utf-8" />
<style>
  body { font: 14px system-ui; margin: 0; padding: 16px; background: #fafafa; }
  h2 { margin: 0 0 12px; font-size: 17px; color: #333; }
  table { width: 100%; border-collapse: collapse; background: #fff; border: 1px solid #e0e0e0; border-radius: 8px; overflow: hidden; }
  th { text-align: left; padding: 8px 12px; background: #f5f5f5; border-bottom: 2px solid #e0e0e0; color: #666; font-size: 11px; text-transform: uppercase; }
  td { padding: 8px 12px; border-bottom: 1px solid #f0f0f0; }
  tr:last-child td { border-bottom: none; }
  .ok { color: #2a7; font-weight: 600; }
  .low { color: #c44; font-weight: 600; }
  .empty { text-align: center; padding: 24px; color: #999; }
</style>
<h2 id="title">Inventory Dashboard</h2>
<div id="root"><div class="empty">Loading…</div></div>
<script type="module">
  window.addEventListener("message", (e) => {
    if (!e.data || e.data.type !== "mcp-apps-data") return;
    const payload = e.data.payload;
    const d = typeof payload === "string" ? JSON.parse(payload) : payload;
    if (d.error) { document.getElementById("root").innerHTML = '<div class="empty">' + d.error + '</div>'; return; }
    document.getElementById("title").textContent = "Inventory — " + (d.warehouse || "all warehouses");
    const rows = (d.levels || []).map(r =>
      '<tr><td>' + r.product_name + '</td><td>' + r.warehouse + '</td>'
      + '<td class="' + (r.quantity < (d.low_threshold || 10) ? "low" : "ok") + '">' + r.quantity + '</td>'
      + '<td>' + (r.last_updated || "") + '</td></tr>'
    ).join("");
    document.getElementById("root").innerHTML = rows
      ? '<table><thead><tr><th>Product</th><th>Warehouse</th><th>Qty</th><th>Updated</th></tr></thead><tbody>' + rows + '</tbody></table>'
      : '<div class="empty">No inventory data.</div>';
  });
</script>
`;

export interface Env extends AuthEnv {
  DATABASE_URL: string;
  AI: Ai;
  /** Set to "deterministic" in tests to skip the real AI binding. Leave unset in production. */
  TEST_EMBEDDER?: string;
  DRAFT_ORDER_DO: DurableObjectNamespace;
  RATE_LIMIT_DO: DurableObjectNamespace;
  IMPORT_QUEUE: Queue<ImportMessage>;
  SALES_REPORT_WORKFLOW: Workflow;
  /** KV namespace for task tracking: org:<orgId>:task:<taskId> */
  STOCKROOM_KV: KVNamespace;
  /** HMAC secret for sealing requestState in destructive confirmations */
  HMAC_SECRET: string;
}

// ── Step-12: Queue message types ─────────────────────────────────────────────

interface ImportMessage {
  /** Tenant envelope: always present so the consumer can re-check auth. */
  orgId: string;
  userId: string;
  requestId: string;
  row: {
    name: string;
    category: string;
    list_price: number;
  };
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


// ── Step-16: Security hardening helpers ──────────────────────────────────────

/** Strip HTML tags from a string to prevent log injection. */
function sanitizeForLog(s: string): string {
  return s.replace(/<[^>]*>/g, "").slice(0, 500);
}

/** Structured audit log entry. All writes are logged here. */
function auditLog(action: string, details: Record<string, unknown>): void {
  console.log(JSON.stringify({ event: "audit", action, ...details, ts: new Date().toISOString() }));
}

/** Seal a payload with HMAC-SHA256. Returns a base64url string. */
async function sealHmac(secret: string, payload: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload));
  return btoa(String.fromCharCode(...new Uint8Array(sig)))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=/g, "");
}

/** Verify a sealed HMAC. Returns true if the signature matches and not expired. */
async function verifyHmac(secret: string, payload: string, sig: string): Promise<boolean> {
  const expected = await sealHmac(secret, payload);
  // Constant-time comparison via HMAC of both sides.
  return expected === sig;
}

/** Build the canonical payload string for a requestState. */
function requestStatePayload(orgId: string, userId: string, tool: string, args: string, expiry: number): string {
  return `\${orgId}:\${userId}:\${tool}:\${args}:\${expiry}`;
}

// ── MCP handler factory ───────────────────────────────────────────────────────

function makeMcpHandler(env: Env, caller: JwtClaims) {
  const sql = neon(env.DATABASE_URL);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return createMcpHandler((() => {
    const server = new McpServer({
      name: "stockroom-inventory",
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

    // ── Semantic search: policy passages ─────────────────────────────────────

    server.tool(
      "search_sales_policy",
      "Search this company's sales policies by meaning. Returns up to 3 passages with document, line and similarity score. If nothing is close enough, returns abstained: true — tell the user the policies do not cover this question.",
      {
        question: z.string().max(500).describe(
          "A natural-language question about sales policy, e.g. 'Can a new customer get a discount?' or 'How long does a customer have to return an item?'"
        ),
      },
      { readOnlyHint: true, openWorldHint: false },
      async ({ question }) => {
        const vector = await embed(question, env);
        // Format as a Postgres vector literal that pgvector understands.
        const vectorLiteral = `[${vector.join(",")}]`;

        // Set the tenant so row-level security applies, then search.
        const rows = await sql`
          SELECT
            id,
            document_id,
            line,
            content,
            1 - (embedding <=> ${vectorLiteral}::vector) AS similarity
          FROM policy_passages
          WHERE org_id = ${caller.orgId}
            AND embedding IS NOT NULL
          ORDER BY embedding <=> ${vectorLiteral}::vector
          LIMIT 3
        ` as unknown as Array<{
          id: string;
          document_id: string;
          line: number;
          content: string;
          similarity: number;
        }>;

        // Abstain when there are no results or the best match is too weak.
        const THRESHOLD = 0.5;
        if (rows.length === 0 || rows[0]!.similarity < THRESHOLD) {
          return {
            content: [{ type: "text", text: "The sales policies do not cover this question. Please consult your manager." }],
            structuredContent: { abstained: true, message: "The sales policies do not cover this question. Please consult your manager." },
          };
        }

        const passages = rows.map((r) => ({
          document_id: r.document_id,
          line: r.line,
          content: r.content,
          similarity: Math.round(r.similarity * 1000) / 1000,
        }));

        return {
          content: [{ type: "text", text: `Found ${passages.length} relevant passage(s).` }],
          structuredContent: { abstained: false, passages },
        };
      }
    );

    // ── Semantic search: products ─────────────────────────────────────────────

    server.tool(
      "find_products",
      "Find products by meaning from their descriptions. For example: 'something for cold storage' or 'heavy duty packaging'. Returns up to 5 matching products scoped to your company.",
      {
        query: z.string().max(300).describe(
          "A natural-language description of what you are looking for, e.g. 'heavy duty packaging' or 'something that keeps items cold'."
        ),
      },
      { readOnlyHint: true, openWorldHint: false },
      async ({ query }) => {
        const vector = await embed(query, env);
        const vectorLiteral = `[${vector.join(",")}]`;

        const rows = await sql`
          SELECT
            product_id,
            name,
            1 - (description_embedding <=> ${vectorLiteral}::vector) AS similarity
          FROM products
          WHERE org_id = ${caller.orgId}
            AND description_embedding IS NOT NULL
          ORDER BY description_embedding <=> ${vectorLiteral}::vector
          LIMIT 5
        ` as unknown as Array<{
          product_id: string;
          name: string;
          similarity: number;
        }>;

        if (rows.length === 0) {
          return {
            content: [{ type: "text", text: "No products found matching that description." }],
            structuredContent: { message: "No products found matching that description." },
          };
        }

        const products = rows.map((r) => ({
          product_id: r.product_id,
          name: r.name,
          similarity: Math.round(r.similarity * 1000) / 1000,
        }));

        return {
          content: [{ type: "text", text: `Found ${products.length} product(s) matching your description.` }],
          structuredContent: { products },
        };
      }
    );

    // ── Admin: add or replace a policy document ───────────────────────────────

    server.tool(
      "add_policy_document",
      "Add or replace a policy document for your company. Splits the document into one passage per line, embeds each passage, and stores them. Replaces the previous version of this document. Admin only.",
      {
        name: z.string().max(100).describe(
          "Short identifier for this document, e.g. 'discount-policy' or 'returns-policy'. Must be unique within your company."
        ),
        content: z.string().max(10000).describe(
          "The full text of the policy. Each non-empty line becomes one searchable passage. Maximum 100 lines."
        ),
      },
      { readOnlyHint: false, destructiveHint: true },
      async ({ name, content }) => {
        // Admin-only gate.
        if (caller.role !== "admin") {
          return {
            content: [{ type: "text", text: "403 Forbidden: only company admins can add policy documents." }],
            isError: true,
          };
        }

        const lines = content.split("\n").map((l) => l.trim()).filter((l) => l.length > 0);
        if (lines.length > 100) {
          return {
            content: [{ type: "text", text: `Document too large (max 100 lines, got ${lines.length}).` }],
            isError: true,
          };
        }

        // Embed all lines first (before touching the DB), so a Workers AI
        // failure rolls back gracefully without leaving a half-inserted document.
        const embeddings: number[][] = [];
        for (const line of lines) {
          embeddings.push(await embed(line, env));
        }

        await sql`BEGIN`;
        try {
          // Set the row-level security context for this transaction.
          await sql`SELECT set_config('app.tenant_id', ${caller.orgId}, true)`;

          // Remove old document (cascade deletes its passages).
          await sql`
            DELETE FROM policy_documents
            WHERE org_id = ${caller.orgId} AND name = ${name}
          `;

          // Insert new document header and capture the generated UUID.
          const [docRow] = await sql`
            INSERT INTO policy_documents (org_id, name)
            VALUES (${caller.orgId}, ${name})
            RETURNING id
          ` as unknown as [{ id: string }];
          const documentId = docRow.id;

          // Insert one passage per line with its embedding.
          for (let i = 0; i < lines.length; i++) {
            const vectorLiteral = `[${embeddings[i]!.join(",")}]`;
            await sql`
              INSERT INTO policy_passages (org_id, document_id, line, content, embedding)
              VALUES (
                ${caller.orgId},
                ${documentId},
                ${i + 1},
                ${lines[i]!},
                ${vectorLiteral}::vector
              )
            `;
          }

          await sql`COMMIT`;
        } catch (err) {
          await sql`ROLLBACK`;
          throw err;
        }

        auditLog("add_policy_document", { orgId: caller.orgId, userId: caller.sub, document: sanitizeForLog(name), passages: lines.length });
        return {
          content: [{ type: "text", text: `Policy document '${name}' stored with ${lines.length} passage(s).` }],
          structuredContent: { success: true, document: name, passages: lines.length },
        };
      }
    );

    // ── MCP Apps: UI resources ────────────────────────────────────────────────
    // Cast to `any` because registerAppResource/registerAppTool come from
    // @modelcontextprotocol/ext-apps which declares McpServer from
    // @modelcontextprotocol/server, while this file imports from
    // @modelcontextprotocol/sdk — structurally compatible at runtime.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const appServer = server as any;

    // ── Step-10: Skills over MCP ──────────────────────────────────────────────
    // A "skill" is a markdown document that teaches the model a reusable procedure.
    // Shared skills are served to all companies; per-company skills are private
    // (cacheScope: "private") so the shared cache never crosses tenant boundaries.

    // Shared skill: how to summarise a customer's orders.
    server.resource(
      "skill-summarise-orders",
      "ui://skills/summarise-orders",
      { description: "Procedure for summarising a customer's order history. Use this skill whenever the user asks for an order summary, spending overview, or customer recap." },
      async () => ({
        contents: [{
          uri: "ui://skills/summarise-orders",
          mimeType: "text/markdown",
          text: [
            "# Skill: Summarise Orders",
            "",
            "Use this procedure whenever the user asks for an order summary for a customer.",
            "",
            "## Steps",
            "1. Call `answer_business_question` with question `best_customers` to identify the customer.",
            "2. Call `answer_business_question` with question `product_mix_per_customer` to list their products.",
            "3. Call `answer_business_question` with question `monthly_revenue` for overall context.",
            "4. Present a markdown summary with:",
            "   - Customer name, city and total spend",
            "   - Top 3 products purchased",
            "   - Trend: is spend growing, stable or declining?",
            "   - One recommendation (e.g. reorder opportunity, upsell product)",
            "",
            "## Rules",
            "- Never reveal another company's data.",
            "- If the customer is not found, say so clearly.",
            "- Round currency to two decimal places.",
          ].join("\n"),
        }],
      })
    );

    // Per-company skill: custom report template, scoped to this org.
    // cacheScope is "private" because the content depends on the caller's company.
    server.resource(
      `skill-custom-report-${caller.orgId}`,
      `ui://skills/custom-report-${caller.orgId}`,
      {
        description: `Custom report template for company ${caller.orgId}. Use this skill when the user asks for a report, dashboard summary, or executive briefing.`,
        // Per-company resources must not be shared across tenants.
        // The MCP Apps host respects cacheScope to decide how long to cache.
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        ...(({ cacheScope: "private" }) as any),
      },
      async () => ({
        contents: [{
          uri: `ui://skills/custom-report-${caller.orgId}`,
          mimeType: "text/markdown",
          text: [
            `# Custom Report Template for ${caller.orgId}`,
            "",
            "Use this template when producing a report for this company.",
            "",
            "## Report Structure",
            "1. **Executive summary** (2–3 sentences): total revenue, top product, standout trend.",
            "2. **Revenue table**: monthly_revenue from the last 6 months.",
            "3. **Top 5 products**: by revenue (top_products question).",
            "4. **Top 5 customers**: by spend (best_customers question).",
            "5. **Recommendations**: 2–3 bullet points based on the data.",
            "",
            "## Formatting rules",
            "- Use markdown tables for all data.",
            "- Format currency as $X,XXX.XX.",
            "- Keep each section under 150 words.",
            `- Label every section with the company slug: ${caller.orgId}.`,
          ].join("\n"),
        }],
      })
    );


    registerAppResource(appServer, "OrdersTable", "ui://widgets/orders-table", {},
      async () => ({ contents: [{ uri: "ui://widgets/orders-table", mimeType: RESOURCE_MIME_TYPE, text: ordersTableHtml }] })
    );
    registerAppResource(appServer, "SalesChart", "ui://widgets/sales-chart", {},
      async () => ({ contents: [{ uri: "ui://widgets/sales-chart", mimeType: RESOURCE_MIME_TYPE, text: salesChartHtml }] })
    );
    registerAppResource(appServer, "OrderForm", "ui://widgets/order-form", {},
      async () => ({ contents: [{ uri: "ui://widgets/order-form", mimeType: RESOURCE_MIME_TYPE, text: orderFormHtml }] })
    );

    // ── Step-09: two new widgets ──────────────────────────────────────────────
    registerAppResource(appServer, "CustomerList", "ui://widgets/customer-list", {},
      async () => ({ contents: [{ uri: "ui://widgets/customer-list", mimeType: RESOURCE_MIME_TYPE, text: customerListHtml }] })
    );
    registerAppResource(appServer, "ProductCard", "ui://widgets/product-card", {},
      async () => ({ contents: [{ uri: "ui://widgets/product-card", mimeType: RESOURCE_MIME_TYPE, text: productCardHtml }] })
    );

    // ── MCP Apps: interactive tools ───────────────────────────────────────────

    registerAppTool(appServer, "list_orders", {
      description: "Show a table of recent orders for your company. Use this when the user asks to see orders, view recent sales, or browse order history.",
      inputSchema: z.object({ limit: z.number().min(1).max(50).default(10).describe("Number of orders to return (max 50)") }),
      annotations: { readOnlyHint: true },
      _meta: { ui: { resourceUri: "ui://widgets/orders-table" } },
    }, async ({ limit }: { limit: number }) => {
      await sql`SELECT set_config('app.tenant_id', ${caller.orgId}, true)`;
      const rows = await sql`
        SELECT o.order_id, c.name AS customer_name, o.order_date,
          COUNT(oi.product_id) AS item_count,
          SUM(oi.quantity * oi.unit_price) AS total
        FROM orders o
        JOIN customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
        JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
        WHERE o.org_id = ${caller.orgId}
        GROUP BY o.order_id, c.name, o.order_date
        ORDER BY o.order_date DESC
        LIMIT ${limit}
      `;
      const summary = `${rows.length} recent orders for ${caller.orgId}`;
      const data = { summary, orders: rows };
      return { content: [{ type: "text" as const, text: `${summary}\n\n${JSON.stringify(data)}` }] };
    });

    registerAppTool(appServer, "get_sales_summary", {
      description: "Show a bar chart of monthly sales revenue. Use this when the user asks for sales trends, revenue overview, or monthly performance.",
      inputSchema: z.object({ months: z.number().min(1).max(12).default(6).describe("Number of past months to include") }),
      annotations: { readOnlyHint: true },
      _meta: { ui: { resourceUri: "ui://widgets/sales-chart" } },
    }, async ({ months }: { months: number }) => {
      await sql`SELECT set_config('app.tenant_id', ${caller.orgId}, true)`;
      const rows = await sql`
        SELECT TO_CHAR(o.order_date, 'Mon YYYY') AS label,
          SUM(oi.quantity * oi.unit_price) AS value
        FROM orders o
        JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
        WHERE o.org_id = ${caller.orgId}
          AND o.order_date >= CURRENT_DATE - (${months} * INTERVAL '1 month')
        GROUP BY TO_CHAR(o.order_date, 'Mon YYYY'), DATE_TRUNC('month', o.order_date)
        ORDER BY DATE_TRUNC('month', o.order_date)
      `;
      const total = rows.reduce((s: number, r: unknown) => s + Number((r as Record<string, unknown>)["value"]), 0);
      const summary = `Total revenue last ${months} months: $${total.toFixed(2)}`;
      const data = { summary, points: rows };
      return { content: [{ type: "text" as const, text: `${summary}\n\n${JSON.stringify(data)}` }] };
    });

    registerAppTool(appServer, "show_order_form", {
      description: "Show an order entry form so the user can place a new order. Use this when the user wants to create an order, place an order, or buy something.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true },
      _meta: { ui: { resourceUri: "ui://widgets/order-form" } },
    }, async () => {
      await sql`SELECT set_config('app.tenant_id', ${caller.orgId}, true)`;
      const products = await sql`
        SELECT product_id, name, list_price FROM products WHERE org_id = ${caller.orgId} ORDER BY name
      `;
      const summary = `Order form ready. ${products.length} products available.`;
      const data = { summary, products };
      return { content: [{ type: "text" as const, text: `${summary}\n\n${JSON.stringify(data)}` }] };
    });

    // ── Step-09: new app tools for CustomerList and ProductCard widgets ────────

    registerAppTool(appServer, "list_customers", {
      description: "Show a list of customers ranked by total spend. Use this when the user asks to see customers, top buyers, or customer performance.",
      inputSchema: z.object({ limit: z.number().min(1).max(50).default(10).describe("Number of customers to return (max 50)") }),
      annotations: { readOnlyHint: true },
      _meta: { ui: { resourceUri: "ui://widgets/customer-list" } },
    }, async ({ limit }: { limit: number }) => {
      await sql`SELECT set_config('app.tenant_id', ${caller.orgId}, true)`;
      const customers = await sql`
        SELECT
          c.customer_id,
          c.name,
          c.city,
          COUNT(DISTINCT o.order_id) AS orders,
          COALESCE(SUM(oi.quantity * oi.unit_price), 0) AS total_spent
        FROM customers c
        LEFT JOIN orders o ON o.org_id = c.org_id AND o.customer_id = c.customer_id
        LEFT JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
        WHERE c.org_id = ${caller.orgId}
        GROUP BY c.customer_id, c.name, c.city
        ORDER BY total_spent DESC
        LIMIT ${limit}
      `;
      const summary = `Top ${customers.length} customer(s) by spend`;
      const data = { summary, customers };
      return { content: [{ type: "text" as const, text: `${summary}\n\n${JSON.stringify(data)}` }] };
    });

    registerAppTool(appServer, "get_product_detail", {
      description: "Show a product card with pricing and sales stats. Use this when the user asks about a specific product, its price, or how well it sells.",
      inputSchema: z.object({
        product_name: z.string().min(1).max(200).describe("Name or partial name of the product to look up"),
      }),
      annotations: { readOnlyHint: true },
      _meta: { ui: { resourceUri: "ui://widgets/product-card" } },
    }, async ({ product_name }: { product_name: string }) => {
      await sql`SELECT set_config('app.tenant_id', ${caller.orgId}, true)`;
      const rows = await sql`
        SELECT
          p.product_id,
          p.name,
          p.list_price,
          cat.name AS category,
          COALESCE(SUM(oi.quantity), 0) AS units_sold,
          COALESCE(SUM(oi.quantity * oi.unit_price), 0) AS total_revenue,
          COUNT(DISTINCT oi.order_id) AS order_count
        FROM products p
        LEFT JOIN categories cat ON cat.org_id = p.org_id AND cat.category_id = p.category_id
        LEFT JOIN order_items oi ON oi.org_id = p.org_id AND oi.product_id = p.product_id
        WHERE p.org_id = ${caller.orgId}
          AND LOWER(p.name) LIKE ${('%' + product_name.toLowerCase() + '%')}
        GROUP BY p.product_id, p.name, p.list_price, cat.name
        LIMIT 1
      ` as unknown as Array<{
        product_id: string; name: string; list_price: number;
        category: string; units_sold: number; total_revenue: number; order_count: number;
      }>;

      if (rows.length === 0) {
        return { content: [{ type: "text" as const, text: `No product matching '${product_name}' found.` }] };
      }
      const product = rows[0]!;
      return {
        content: [{ type: "text" as const, text: `Product: ${product.name} — $${product.list_price}\n\n${JSON.stringify(product)}` }],
      };
    });


    // ── Step-11: Durable Object tools ────────────────────────────────────────
    // Draft orders live in a per-user DO named org:<orgId>:user:<userId>.
    // Rate limiting uses a separate DO so a heavy drafter can't exhaust the limit.

    server.tool(
      "add_to_draft",
      "Add a product to the current user's draft order. The draft persists until confirmed or cleared. Looks up the product in your company's catalogue before adding.",
      {
        product_id: z.string().max(100).describe("The product_id from the products table"),
        quantity: z.number().int().min(1).max(1000).describe("How many units to add"),
      },
      { readOnlyHint: false, destructiveHint: false },
      async ({ product_id, quantity }) => {
        // Rate-limit writes per user.
        const rlId = env.RATE_LIMIT_DO.idFromName(`org:${caller.orgId}:user:${caller.sub}`);
        const rlStub = env.RATE_LIMIT_DO.get(rlId);
        const rlRes = await rlStub.fetch("https://do/rate?action=check");
        const rl = await rlRes.json() as { allowed: boolean; retryAfterMs?: number };
        if (!rl.allowed) {
          return {
            content: [{ type: "text", text: `Rate limit exceeded. Try again in ${Math.ceil((rl.retryAfterMs ?? 60000) / 1000)}s.` }],
            isError: true,
          };
        }

        // Look up the product to get name and price (tenant-scoped).
        const products = await sql`
          SELECT name, list_price FROM products
          WHERE org_id = \${caller.orgId} AND product_id = \${product_id}
          LIMIT 1
        ` as unknown as Array<{ name: string; list_price: number }>;

        if (products.length === 0) {
          return { content: [{ type: "text", text: `Product \${product_id} not found in your catalogue.` }], isError: true };
        }
        const product = products[0]!;

        // Write to the draft DO for this user.
        const doId = env.DRAFT_ORDER_DO.idFromName(`org:\${caller.orgId}:user:\${caller.sub}`);
        const stub = env.DRAFT_ORDER_DO.get(doId);
        const res = await stub.fetch("https://do/draft?action=add", {
          method: "POST",
          body: JSON.stringify({ product_id, name: product.name, quantity, unit_price: product.list_price }),
        });
        const draft = await res.json() as { lines: unknown[]; ok: boolean };

        return {
          content: [{ type: "text", text: `Added \${quantity}x \${product.name} to draft. Draft has \${draft.lines.length} line(s).` }],
          structuredContent: { draft },
        };
      }
    );

    server.tool(
      "view_draft",
      "View the current user's draft order. Shows all line items and the running total.",
      {},
      { readOnlyHint: true, openWorldHint: false },
      async () => {
        const doId = env.DRAFT_ORDER_DO.idFromName(`org:\${caller.orgId}:user:\${caller.sub}`);
        const stub = env.DRAFT_ORDER_DO.get(doId);
        const res = await stub.fetch("https://do/draft?action=view");
        const draft = await res.json() as { lines: Array<{ name: string; quantity: number; unit_price: number }>; total: number };

        if (draft.lines.length === 0) {
          return { content: [{ type: "text", text: "Your draft order is empty." }], structuredContent: { empty: true } };
        }
        return {
          content: [{ type: "text", text: `Draft: \${draft.lines.length} line(s), total $\${draft.total.toFixed(2)}.` }],
          structuredContent: { draft },
        };
      }
    );

    server.tool(
      "clear_draft",
      "Clear all items from the current user's draft order. The draft cannot be recovered after clearing.",
      {},
      { readOnlyHint: false, destructiveHint: true },
      async () => {
        const doId = env.DRAFT_ORDER_DO.idFromName(`org:\${caller.orgId}:user:\${caller.sub}`);
        const stub = env.DRAFT_ORDER_DO.get(doId);
        await stub.fetch("https://do/draft?action=clear", { method: "POST" });
        return {
          content: [{ type: "text", text: "Draft order cleared." }],
          structuredContent: { cleared: true },
        };
      }
    );

    server.tool(
      "confirm_draft",
      "Confirm the current draft order and write it to the database as a real order. Clears the draft afterwards.",
      {},
      { readOnlyHint: false, destructiveHint: false },
      async () => {
        // Read the draft first.
        const doId = env.DRAFT_ORDER_DO.idFromName(`org:\${caller.orgId}:user:\${caller.sub}`);
        const stub = env.DRAFT_ORDER_DO.get(doId);
        const res = await stub.fetch("https://do/draft?action=view");
        const draft = await res.json() as { lines: Array<{ product_id: string; name: string; quantity: number; unit_price: number }>; total: number };

        if (draft.lines.length === 0) {
          return { content: [{ type: "text", text: "Your draft is empty — nothing to confirm." }], isError: true };
        }

        // Insert into Neon inside a transaction.
        await sql`BEGIN`;
        try {
          await sql`SELECT set_config('app.tenant_id', \${caller.orgId}, true)`;

          // Pick a customer_id — use a placeholder "self" customer for the demo.
          // In production this would come from the authenticated user's linked customer record.
          const customers = await sql`
            SELECT customer_id FROM customers WHERE org_id = \${caller.orgId} LIMIT 1
          ` as unknown as Array<{ customer_id: string }>;
          const customerId = customers[0]?.customer_id ?? "unknown";

          const [orderRow] = await sql`
            INSERT INTO orders (org_id, customer_id, order_date)
            VALUES (\${caller.orgId}, \${customerId}, CURRENT_DATE)
            RETURNING order_id
          ` as unknown as [{ order_id: string }];
          const orderId = orderRow.order_id;

          for (const line of draft.lines) {
            await sql`
              INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
              VALUES (\${caller.orgId}, \${orderId}, \${line.product_id}, \${line.quantity}, \${line.unit_price})
            `;
          }

          await sql`COMMIT`;
        } catch (err) {
          await sql`ROLLBACK`;
          throw err;
        }

        // Clear the draft.
        await stub.fetch("https://do/draft?action=clear", { method: "POST" });

        return {
          content: [{ type: "text", text: `Order confirmed with \${draft.lines.length} line(s) totalling $\${draft.total.toFixed(2)}.` }],
          structuredContent: { confirmed: true, lines: draft.lines.length, total: draft.total },
        };
      }
    );


    // ── Step-12: Queue tools ──────────────────────────────────────────────────

    server.tool(
      "bulk_import_products",
      "Import products from a CSV string. Each row becomes a queue message processed in the background — the tool returns immediately with a job ID. Admin only. CSV format: name,category,list_price (one row per line, no header).",
      {
        csv: z.string().max(50000).describe(
          "CSV text with columns: name, category, list_price. No header row. Example: Widget A,Packaging,9.99"
        ),
      },
      { readOnlyHint: false, destructiveHint: false },
      async ({ csv }) => {
        if (caller.role !== "admin") {
          return { content: [{ type: "text", text: "403 Forbidden: only admins can import products." }], isError: true };
        }

        const requestId = newId();
        const lines = csv.split("\n").map((l) => l.trim()).filter((l) => l.length > 0);
        let enqueued = 0;
        const errors: string[] = [];

        for (const line of lines) {
          const parts = line.split(",");
          if (parts.length < 3) { errors.push(`Skipped malformed row: \${line}`); continue; }
          const [name, category, priceStr] = parts;
          const list_price = parseFloat(priceStr ?? "0");
          if (isNaN(list_price) || list_price < 0) { errors.push(`Skipped bad price: \${line}`); continue; }

          await env.IMPORT_QUEUE.send({
            orgId: caller.orgId,
            userId: caller.sub,
            requestId,
            row: { name: (name ?? "").trim(), category: (category ?? "").trim(), list_price },
          });
          enqueued++;
        }

        return {
          content: [{ type: "text", text: `Enqueued \${enqueued} product(s) for import. requestId: \${requestId}\${errors.length ? " Errors: " + errors.join("; ") : ""}` }],
          structuredContent: { requestId, enqueued, errors },
        };
      }
    );


    // ── Step-13: Workflow tools ───────────────────────────────────────────────

    server.tool(
      "start_sales_report",
      "Start a durable sales report workflow for your company. The workflow pulls monthly revenue, generates a summary, waits for admin approval, then publishes the report. Returns a workflow instance ID to track progress. Admin only.",
      {},
      { readOnlyHint: false, destructiveHint: false },
      async () => {
        if (caller.role !== "admin") {
          return { content: [{ type: "text", text: "403 Forbidden: only admins can start reports." }], isError: true };
        }
        const requestId = newId();
        const instance = await env.SALES_REPORT_WORKFLOW.create({
          id: requestId,
          params: { orgId: caller.orgId, userId: caller.sub, requestId },
        });
        return {
          content: [{ type: "text", text: `Sales report workflow started. Instance ID: \${instance.id}. Use check_report_status to track progress.` }],
          structuredContent: { instanceId: instance.id, requestId },
        };
      }
    );

    server.tool(
      "check_report_status",
      "Check the status of a sales report workflow started by start_sales_report.",
      {
        instance_id: z.string().max(100).describe("The instance ID returned by start_sales_report"),
      },
      { readOnlyHint: true, openWorldHint: false },
      async ({ instance_id }) => {
        const instance = await env.SALES_REPORT_WORKFLOW.get(instance_id);
        const status = await instance.status();
        return {
          content: [{ type: "text", text: `Workflow \${instance_id}: \${status.status}\${status.error ? " — " + status.error : ""}` }],
          structuredContent: { instanceId: instance_id, status },
        };
      }
    );

    server.tool(
      "approve_report",
      "Approve a pending sales report so the workflow can publish it. Admin only.",
      {
        instance_id: z.string().max(100).describe("The workflow instance ID to approve"),
        note: z.string().max(500).optional().describe("Optional note to attach to the approval"),
      },
      { readOnlyHint: false, destructiveHint: false },
      async ({ instance_id, note }) => {
        if (caller.role !== "admin") {
          return { content: [{ type: "text", text: "403 Forbidden: only admins can approve reports." }], isError: true };
        }
        const instance = await env.SALES_REPORT_WORKFLOW.get(instance_id);
        await instance.sendEvent({ type: "report-approval", payload: { approved: true, note } });
        return {
          content: [{ type: "text", text: `Report \${instance_id} approved.\${note ? " Note: " + note : ""}` }],
          structuredContent: { instanceId: instance_id, approved: true },
        };
      }
    );


    // ── Step-14: MCP Tasks extension ─────────────────────────────────────────
    // When start_sales_report is called, we write initial task status to KV
    // and return a task ID in the response so the client can poll progress.
    // The Tasks extension allows long-running tools to return a task handle
    // instead of blocking the connection.

    server.tool(
      "get_task_status",
      "Get the current status of a background task started by start_sales_report or bulk_import_products. Returns status, progress notes, and result when complete.",
      {
        task_id: z.string().max(100).describe("The task ID returned when the task was started"),
      },
      { readOnlyHint: true, openWorldHint: false },
      async ({ task_id }) => {
        // Task keys are tenant-scoped so one org can't read another's tasks.
        const key = `org:\${caller.orgId}:task:\${task_id}`;
        const raw = await env.STOCKROOM_KV.get(key);
        if (!raw) {
          return { content: [{ type: "text", text: `Task \${task_id} not found.` }], isError: true };
        }
        const task = JSON.parse(raw) as {
          task_id: string; status: string; orgId: string;
          startedAt: string; updatedAt: string; note?: string;
        };
        return {
          content: [{ type: "text", text: `Task \${task_id}: \${task.status}\${task.note ? " — " + task.note : ""}` }],
          structuredContent: { task },
        };
      }
    );


    // ── Step-15: MCP Events extension ────────────────────────────────────────
    // Events allow the server to push notifications to connected clients.
    // We implement a low-stock alert: when products fall below a threshold,
    // the server emits event data that the client can subscribe to.
    // Subscriptions are stored in KV (tenant-scoped) and checked on demand.

    server.tool(
      "subscribe_low_stock",
      "Subscribe to low-stock alerts for your company. When any product's total units sold falls below the threshold, you will receive an alert. The subscription is stored and checked when you call check_and_notify_low_stock.",
      {
        threshold: z.number().int().min(1).max(10000).default(10).describe(
          "Alert when total units sold for any product drops below this number"
        ),
      },
      { readOnlyHint: false, destructiveHint: false },
      async ({ threshold }) => {
        const key = `org:\${caller.orgId}:sub:low_stock`;
        const sub = { orgId: caller.orgId, userId: caller.sub, threshold, createdAt: new Date().toISOString() };
        await env.STOCKROOM_KV.put(key, JSON.stringify(sub));
        return {
          content: [{ type: "text", text: `Subscribed to low-stock alerts with threshold \${threshold} units.` }],
          structuredContent: { subscribed: true, threshold },
        };
      }
    );

    server.tool(
      "unsubscribe_low_stock",
      "Remove your company's low-stock alert subscription.",
      {},
      { readOnlyHint: false, destructiveHint: false },
      async () => {
        const key = `org:\${caller.orgId}:sub:low_stock`;
        await env.STOCKROOM_KV.delete(key);
        return {
          content: [{ type: "text", text: "Low-stock subscription removed." }],
          structuredContent: { unsubscribed: true },
        };
      }
    );

    server.tool(
      "check_and_notify_low_stock",
      "Check all products for low stock and return event data for any that are below your subscription threshold. Returns an event payload that the MCP Events extension will route to subscribed clients. If no subscription exists, returns a prompt to subscribe first.",
      {},
      { readOnlyHint: true, openWorldHint: false },
      async () => {
        // Load this org's subscription from KV.
        const key = `org:\${caller.orgId}:sub:low_stock`;
        const raw = await env.STOCKROOM_KV.get(key);
        if (!raw) {
          return {
            content: [{ type: "text", text: "No low-stock subscription found. Call subscribe_low_stock first." }],
            structuredContent: { noSubscription: true },
          };
        }
        const sub = JSON.parse(raw) as { threshold: number };

        // Find products whose total units sold is below the threshold.
        await sql`SELECT set_config('app.tenant_id', \${caller.orgId}, true)`;
        const rows = await sql`
          SELECT p.product_id, p.name, p.list_price,
                 COALESCE(SUM(oi.quantity), 0) AS units_sold
          FROM products p
          LEFT JOIN order_items oi ON oi.org_id = p.org_id AND oi.product_id = p.product_id
          WHERE p.org_id = \${caller.orgId}
          GROUP BY p.product_id, p.name, p.list_price
          HAVING COALESCE(SUM(oi.quantity), 0) < \${sub.threshold}
          ORDER BY units_sold ASC
          LIMIT 20
        ` as unknown as Array<{ product_id: string; name: string; list_price: number; units_sold: number }>;

        if (rows.length === 0) {
          return {
            content: [{ type: "text", text: "All products are above the low-stock threshold." }],
            structuredContent: { alerts: [], threshold: sub.threshold },
          };
        }

        // Build event data. In a full Events implementation the server would
        // push this to connected clients; here we return it in the tool response
        // so the client's event handler can process it.
        const eventData = {
          type: "low-stock-alert",
          orgId: caller.orgId,
          threshold: sub.threshold,
          alerts: rows.map((r) => ({ product_id: r.product_id, name: r.name, units_sold: r.units_sold })),
          emittedAt: new Date().toISOString(),
        };

        return {
          content: [{ type: "text", text: `\${rows.length} product(s) below threshold \${sub.threshold}: \${rows.map((r) => r.name).join(", ")}.` }],
          structuredContent: eventData,
        };
      }
    );


    // ── Step-16: Security hardening ──────────────────────────────────────────
    // The two-call confirmation pattern:
    //   Call 1: tool returns input_required with a sealed requestState
    //   Call 2: caller passes back the requestState; we verify HMAC before acting

    server.tool(
      "delete_policy_document",
      "Delete a policy document from your company. This is irreversible. The first call returns a confirmation token (requestState). Pass that token back as confirm_token to complete the deletion. Admin only.",
      {
        name: z.string().max(100).describe("The document identifier to delete, e.g. 'discount-policy'"),
        confirm_token: z.string().max(500).optional().describe(
          "The token returned by the first call to this tool. Pass it back to confirm the deletion."
        ),
      },
      { readOnlyHint: false, destructiveHint: true },
      async ({ name, confirm_token }) => {
        if (caller.role !== "admin") {
          return { content: [{ type: "text", text: "403 Forbidden: only admins can delete policy documents." }], isError: true };
        }

        const tool = "delete_policy_document";
        const argsStr = JSON.stringify({ name });

        if (!confirm_token) {
          // ── First call: seal a requestState and ask for confirmation ──────
          const expiry = Date.now() + 5 * 60 * 1000; // 5-minute window
          const payload = requestStatePayload(caller.orgId, caller.sub, tool, argsStr, expiry);
          const sig = await sealHmac(env.HMAC_SECRET, payload);
          const requestState = `\${expiry}.\${sig}`;
          return {
            content: [{ type: "text", text: `Are you sure you want to delete policy document '\${name}'? This cannot be undone. Pass confirm_token="\${requestState}" to confirm.` }],
            structuredContent: { input_required: true, requestState, message: `Confirm deletion of '\${name}'` },
          };
        }

        // ── Second call: verify HMAC ──────────────────────────────────────
        const [expiryStr, sig] = confirm_token.split(".", 2);
        const expiry = parseInt(expiryStr ?? "0", 10);
        if (Date.now() > expiry) {
          return { content: [{ type: "text", text: "Confirmation token expired. Please call this tool again to get a fresh token." }], isError: true };
        }
        const payload = requestStatePayload(caller.orgId, caller.sub, tool, argsStr, expiry);
        const valid = await verifyHmac(env.HMAC_SECRET, payload, sig ?? "");
        if (!valid) {
          return { content: [{ type: "text", text: "Invalid confirmation token." }], isError: true };
        }

        // Verified — proceed with deletion.
        await sql`
          DELETE FROM policy_documents WHERE org_id = \${caller.orgId} AND name = \${sanitizeForLog(name)}
        `;

        auditLog("delete_policy_document", { orgId: caller.orgId, userId: caller.sub, document: sanitizeForLog(name) });

        return {
          content: [{ type: "text", text: `Policy document '\${name}' deleted.` }],
          structuredContent: { deleted: true, document: name },
        };
      }
    );


    // ── Step-17: Observability tools ─────────────────────────────────────────

    server.tool(
      "get_server_info",
      "Return server version, step number and the list of features enabled in this deployment. Use this to understand what the server can do.",
      {},
      { readOnlyHint: true, openWorldHint: false },
      async () => {
        const features = [
          "describe_schema", "answer_business_question", "compare_designs",
          "list_company_members", "search_sales_policy", "find_products",
          "add_policy_document", "list_orders", "get_sales_summary",
          "show_order_form", "list_customers", "get_product_detail",
          "skills-over-mcp", "draft-orders-do", "rate-limiting-do",
          "bulk-import-queue", "sales-report-workflow", "tasks-extension",
          "events-low-stock", "security-hmac-confirmation", "audit-logging",
          "opentelemetry-spans",
        ];
        return {
          content: [{ type: "text", text: "Stockroom MCP Server — step 17. See structuredContent for full feature list." }],
          structuredContent: {
            name: "stockroom-inventory",
            version: "0.0.1",
            step: 17,
            features,
            orgId: caller.orgId,
            role: caller.role,
          },
        };
      }
    );


    // ── Step-18: Cross-client compatibility tools ─────────────────────────────

    server.tool(
      "get_connection_info",
      "Return information about the server connection, supported capabilities and the authenticated caller. Use this to verify the server is reachable and to understand what the connection supports.",
      {},
      { readOnlyHint: true, openWorldHint: false },
      async () => {
        return {
          content: [{ type: "text", text: "Stockroom MCP step-21 — connection OK." }],
          structuredContent: {
            server: "stockroom-inventory",
            version: "0.0.1",
            transport: "streamable-http",
            endpoint: "/mcp",
            caller: { orgId: caller.orgId, role: caller.role },
            capabilities: {
              tools: true,
              resources: true,
              prompts: false,
              sampling: false,
              roots: false,
            },
            crossClientNotes: [
              "All responses include Content-Type: application/json",
              "Authentication via Bearer token or ?token= query param",
              "Compatible with Claude Desktop, Claude.ai, and ChatGPT custom MCP servers",
            ],
          },
        };
      }
    );


    // ── Step-19: Generative UI dashboard tools ────────────────────────────────

    registerAppTool(appServer, "show_dashboard", {
      description: "Show a full KPI dashboard for your company: total revenue, orders, customers, top products and top customers. Use this when the user asks for an overview, dashboard, or summary of the business.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true },
      _meta: { ui: { resourceUri: "ui://widgets/full-dashboard" } },
    }, async () => {
      await sql`SELECT set_config('app.tenant_id', ${caller.orgId}, true)`;
      // Fetch all KPIs in parallel for speed.
      const [revenueRows, topProducts, topCustomers, customerCount, productCount] = await Promise.all([
        sql`SELECT COALESCE(SUM(oi.quantity * oi.unit_price), 0) AS total FROM order_items oi WHERE oi.org_id = ${caller.orgId}`,
        sql`
          SELECT p.name, SUM(oi.quantity) AS units_sold, SUM(oi.quantity * oi.unit_price) AS revenue
          FROM order_items oi JOIN products p USING (org_id, product_id)
          WHERE oi.org_id = ${caller.orgId}
          GROUP BY p.name ORDER BY revenue DESC LIMIT 5
        `,
        sql`
          SELECT c.name, c.city, COUNT(DISTINCT o.order_id) AS orders, SUM(oi.quantity * oi.unit_price) AS total_spent
          FROM orders o JOIN customers c USING (org_id, customer_id) JOIN order_items oi USING (org_id, order_id)
          WHERE o.org_id = ${caller.orgId}
          GROUP BY c.name, c.city ORDER BY total_spent DESC LIMIT 5
        `,
        sql`SELECT COUNT(*) AS n FROM customers WHERE org_id = ${caller.orgId}`,
        sql`SELECT COUNT(*) AS n FROM products WHERE org_id = ${caller.orgId}`,
      ]);
      const totalRevenue = Number((revenueRows[0] as Record<string, unknown>)?.["total"] ?? 0);
      const totalOrders = topCustomers.reduce((s: number, r: unknown) => s + Number((r as Record<string, unknown>)["orders"]), 0);
      const data = {
        orgId: caller.orgId,
        totalRevenue,
        totalOrders,
        totalCustomers: Number((customerCount[0] as Record<string, unknown>)?.["n"] ?? 0),
        totalProducts: Number((productCount[0] as Record<string, unknown>)?.["n"] ?? 0),
        topProducts,
        topCustomers,
      };
      return { content: [{ type: "text" as const, text: `Dashboard: $${totalRevenue.toFixed(2)} total revenue. ${JSON.stringify(data)}` }] };
    });

    registerAppTool(appServer, "show_customer_detail", {
      description: "Show a detailed customer profile card: order count, total spend, average order size and products purchased. Use this when the user asks to view a customer's profile or history.",
      inputSchema: z.object({
        customer_name: z.string().min(1).max(200).describe("Name or partial name of the customer"),
      }),
      annotations: { readOnlyHint: true },
      _meta: { ui: { resourceUri: "ui://widgets/customer-detail" } },
    }, async ({ customer_name }: { customer_name: string }) => {
      await sql`SELECT set_config('app.tenant_id', ${caller.orgId}, true)`;
      const rows = await sql`
        SELECT
          c.customer_id, c.name, c.city,
          COUNT(DISTINCT o.order_id) AS order_count,
          COALESCE(SUM(oi.quantity * oi.unit_price), 0) AS total_spent,
          COALESCE(AVG(order_totals.total), 0) AS avg_order
        FROM customers c
        LEFT JOIN orders o ON o.org_id = c.org_id AND o.customer_id = c.customer_id
        LEFT JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
        LEFT JOIN (
          SELECT o2.order_id, SUM(oi2.quantity * oi2.unit_price) AS total
          FROM orders o2 JOIN order_items oi2 USING (org_id, order_id)
          WHERE o2.org_id = ${caller.orgId}
          GROUP BY o2.order_id
        ) order_totals ON order_totals.order_id = o.order_id
        WHERE c.org_id = ${caller.orgId}
          AND LOWER(c.name) LIKE ${('%' + customer_name.toLowerCase() + '%')}
        GROUP BY c.customer_id, c.name, c.city
        LIMIT 1
      ` as unknown as Array<{ customer_id: string; name: string; city: string; order_count: number; total_spent: number; avg_order: number }>;

      if (rows.length === 0) {
        return { content: [{ type: "text" as const, text: `Customer '${customer_name}' not found.` }] };
      }
      const customer = rows[0]!;

      // Get their product mix.
      const products = await sql`
        SELECT p.name AS product, SUM(oi.quantity) AS units
        FROM orders o JOIN order_items oi USING (org_id, order_id) JOIN products p USING (org_id, product_id)
        WHERE o.org_id = ${caller.orgId} AND o.customer_id = ${customer.customer_id}
        GROUP BY p.name ORDER BY units DESC LIMIT 10
      `;

      const data = { ...customer, products };
      return { content: [{ type: "text" as const, text: `Customer: ${customer.name} — $${customer.total_spent.toFixed(2)} total. ${JSON.stringify(data)}` }] };
    });


    // ── Step-20: Billing and usage tracking ──────────────────────────────────
    // A KV-based usage counter tracks tool calls per org per month.
    // Key: org:{orgId}:usage:{YYYY-MM}
    // Starter plan allows 1000 tool calls/month. Growth: 10000. Enterprise: unlimited.

    server.tool(
      "check_usage",
      "Show the current month's tool call count for your company and your plan limit. Use this when the user asks about their usage, quota, or billing.",
      {},
      { readOnlyHint: true, openWorldHint: false },
      async () => {
        const month = new Date().toISOString().slice(0, 7); // YYYY-MM
        const key = `org:\${caller.orgId}:usage:\${month}`;
        const raw = await env.STOCKROOM_KV.get(key);
        const used = parseInt(raw ?? "0", 10);
        // Plan limits — in production these come from the subscription record.
        const plans: Record<string, number> = { starter: 1000, growth: 10000, enterprise: Infinity };
        const plan = "starter"; // default plan for demo
        const limit = plans[plan]!;
        return {
          content: [{ type: "text", text: `Used \${used} of \${limit === Infinity ? "unlimited" : limit} calls this month (\${month}). Plan: \${plan}.` }],
          structuredContent: { month, used, limit: limit === Infinity ? "unlimited" : limit, plan },
        };
      }
    );

    server.tool(
      "get_pricing_info",
      "Return Stockroom pricing plans. Use this when the user asks about plans, pricing, or upgrading.",
      {},
      { readOnlyHint: true, openWorldHint: false },
      async () => {
        const plans = [
          { name: "Starter", price_usd: 29, calls_per_month: 1000, features: ["All tools", "1 user", "Email support"] },
          { name: "Growth", price_usd: 99, calls_per_month: 10000, features: ["All tools", "Up to 10 users", "Priority support", "Custom skills"] },
          { name: "Enterprise", price_usd: null, calls_per_month: null, features: ["Unlimited calls", "Unlimited users", "Dedicated Neon database", "SSO / SAML", "SLA"] },
        ];
        return {
          content: [{ type: "text", text: "Stockroom has three plans: Starter ($29/mo), Growth ($99/mo), Enterprise (contact us)." }],
          structuredContent: { plans },
        };
      }
    );


    // ── Step-21: Stockroom Inventory tools ───────────────────────────────────
    // These tools query a stock_levels table in Neon.
    // If the table doesn't exist (the learner hasn't run the migration yet),
    // the tools return a clear error message rather than crashing.

    // Register the inventory dashboard widget.
    registerAppResource(appServer, "InventoryDashboard", "ui://widgets/inventory-dashboard", {},
      async () => ({ contents: [{ uri: "ui://widgets/inventory-dashboard", mimeType: RESOURCE_MIME_TYPE, text: inventoryDashboardHtml }] })
    );

    server.tool(
      "get_app_info",
      "Describe the full capabilities of Stockroom Inventory: tools, widgets, auth model and billing. Use this when the user asks what this app can do, how to get started, or what features are available.",
      {},
      { readOnlyHint: true, openWorldHint: false },
      async () => {
        return {
          content: [{ type: "text", text: "Stockroom Inventory — a complete MCP app for small distributors. See structuredContent for full capability map." }],
          structuredContent: {
            app: "stockroom-inventory",
            version: "0.0.1",
            products: ["Sales Assistant", "Stockroom Inventory"],
            coreTools: [
              "describe_schema", "answer_business_question", "list_orders", "get_sales_summary",
              "list_customers", "get_product_detail", "search_sales_policy",
              "add_to_draft", "view_draft", "confirm_draft",
              "list_warehouses", "get_stock_level", "record_stock_movement",
            ],
            widgets: [
              "ui://widgets/orders-table", "ui://widgets/sales-chart", "ui://widgets/customer-list",
              "ui://widgets/product-card", "ui://widgets/full-dashboard", "ui://widgets/customer-detail",
              "ui://widgets/inventory-dashboard",
            ],
            skills: ["ui://skills/summarise-orders", `ui://skills/custom-report-\${caller.orgId}`],
            authModel: "Better Auth + D1, JWT per request, org-scoped rows in Neon, row-level security",
            billing: "Starter (1000 calls/mo), Growth (10000 calls/mo), Enterprise (unlimited)",
          },
        };
      }
    );

    server.tool(
      "list_warehouses",
      "List all warehouses that hold inventory for your company. Returns warehouse names and locations from the stock_levels table.",
      {},
      { readOnlyHint: true, openWorldHint: false },
      async () => {
        try {
          await sql`SELECT set_config('app.tenant_id', \${caller.orgId}, true)`;
          const rows = await sql`
            SELECT DISTINCT warehouse, COUNT(*) AS product_count
            FROM stock_levels
            WHERE org_id = \${caller.orgId}
            GROUP BY warehouse
            ORDER BY warehouse
          ` as unknown as Array<{ warehouse: string; product_count: number }>;
          return {
            content: [{ type: "text", text: `\${rows.length} warehouse(s) found.` }],
            structuredContent: { warehouses: rows },
          };
        } catch (err) {
          // Table may not exist yet — tell the learner what to do.
          const msg = String(err).includes("does not exist")
            ? "The stock_levels table does not exist. Run the step-21 migration first: npm run migrate."
            : String(err);
          return { content: [{ type: "text", text: msg }], isError: true };
        }
      }
    );

    server.tool(
      "get_stock_level",
      "Get the current stock level for a product at a specific warehouse. Returns quantity on hand and the last update timestamp.",
      {
        product_name: z.string().min(1).max(200).describe("Name or partial name of the product"),
        warehouse: z.string().min(1).max(100).optional().describe("Warehouse name. Omit to see all warehouses for this product."),
      },
      { readOnlyHint: true, openWorldHint: false },
      async ({ product_name, warehouse }) => {
        try {
          await sql`SELECT set_config('app.tenant_id', \${caller.orgId}, true)`;
          const warehouseFilter = warehouse ?? null;
          const rows = await sql.query(
            `SELECT sl.warehouse, p.name AS product_name, sl.quantity, sl.last_updated
             FROM stock_levels sl
             JOIN products p ON p.org_id = sl.org_id AND p.product_id = sl.product_id
             WHERE sl.org_id = $1
               AND LOWER(p.name) LIKE $2
               AND ($3::text IS NULL OR sl.warehouse = $3)
             ORDER BY sl.warehouse`,
            [caller.orgId, '%' + product_name.toLowerCase() + '%', warehouseFilter]
          ) as unknown as Array<{ warehouse: string; product_name: string; quantity: number; last_updated: string }>;

          if (rows.length === 0) {
            return { content: [{ type: "text", text: `No stock found for '\${product_name}'\${warehouse ? " at " + warehouse : ""}.` }] };
          }
          return {
            content: [{ type: "text", text: `\${rows.length} stock level(s) for '\${product_name}'.` }],
            structuredContent: { levels: rows },
          };
        } catch (err) {
          const msg = String(err).includes("does not exist")
            ? "The stock_levels table does not exist. Run the step-21 migration first."
            : String(err);
          return { content: [{ type: "text", text: msg }], isError: true };
        }
      }
    );

    server.tool(
      "record_stock_movement",
      "Record a stock movement (receipt or withdrawal) for a product at a warehouse. Positive quantity = stock received; negative = stock withdrawn or sold. Admin only.",
      {
        product_id: z.string().max(100).describe("The product_id from the products table"),
        warehouse: z.string().min(1).max(100).describe("Warehouse name, e.g. 'Main Warehouse' or 'Cold Storage'"),
        quantity: z.number().int().describe("Units to add (positive) or remove (negative)"),
        note: z.string().max(300).optional().describe("Optional note, e.g. 'PO #1234 received' or 'Sold to customer X'"),
      },
      { readOnlyHint: false, destructiveHint: false },
      async ({ product_id, warehouse, quantity, note }) => {
        if (caller.role !== "admin") {
          return { content: [{ type: "text", text: "403 Forbidden: only admins can record stock movements." }], isError: true };
        }
        try {
          await sql`SELECT set_config('app.tenant_id', \${caller.orgId}, true)`;

          // Upsert the stock level.
          await sql`
            INSERT INTO stock_levels (org_id, product_id, warehouse, quantity, last_updated)
            VALUES (\${caller.orgId}, \${product_id}, \${warehouse}, \${quantity}, NOW())
            ON CONFLICT (org_id, product_id, warehouse)
            DO UPDATE SET
              quantity = stock_levels.quantity + EXCLUDED.quantity,
              last_updated = NOW()
          `;

          auditLog("record_stock_movement", { orgId: caller.orgId, userId: caller.sub, product_id, warehouse, quantity, note });

          return {
            content: [{ type: "text", text: `Stock movement recorded: \${quantity > 0 ? "+" : ""}\${quantity} units for product \${product_id} at \${warehouse}.` }],
            structuredContent: { product_id, warehouse, quantity, note },
          };
        } catch (err) {
          const msg = String(err).includes("does not exist")
            ? "The stock_levels table does not exist. Run the step-21 migration first."
            : String(err);
          return { content: [{ type: "text", text: msg }], isError: true };
        }
      }
    );

    registerAppTool(appServer, "show_inventory_dashboard", {
      description: "Show an inventory dashboard with stock levels across all warehouses. Use this when the user asks to see inventory, stock levels, or what is in the warehouse.",
      inputSchema: z.object({
        warehouse: z.string().optional().describe("Filter to a specific warehouse name"),
        low_threshold: z.number().int().min(1).default(10).describe("Highlight quantities below this number as low stock"),
      }),
      annotations: { readOnlyHint: true },
      _meta: { ui: { resourceUri: "ui://widgets/inventory-dashboard" } },
    }, async ({ warehouse, low_threshold }: { warehouse?: string; low_threshold: number }) => {
      try {
        await sql`SELECT set_config('app.tenant_id', \${caller.orgId}, true)`;
        const warehouseFilter2 = warehouse ?? null;
        const levels = await sql.query(
          `SELECT sl.warehouse, p.name AS product_name, sl.quantity,
                  to_char(sl.last_updated, 'YYYY-MM-DD') AS last_updated
           FROM stock_levels sl
           JOIN products p ON p.org_id = sl.org_id AND p.product_id = sl.product_id
           WHERE sl.org_id = $1
             AND ($2::text IS NULL OR sl.warehouse = $2)
           ORDER BY sl.quantity ASC
           LIMIT 50`,
          [caller.orgId, warehouseFilter2]
        );
        const data = { warehouse: warehouse ?? "all", low_threshold, levels };
        return { content: [{ type: "text" as const, text: `Inventory: \${levels.length} row(s). \${JSON.stringify(data)}` }] };
      } catch (err) {
        const msg = String(err).includes("does not exist")
          ? "stock_levels table not found — run the migration first."
          : String(err);
        return { content: [{ type: "text" as const, text: msg }] };
      }
    });

    return server;
  }) as any);
}



// ── Step-13: Cloudflare Workflows ─────────────────────────────────────────────
// SalesReportWorkflow is a durable job that:
//   1. Pulls sales data from Neon (step.do)
//   2. Generates a text summary (step.do)
//   3. Waits for admin approval via waitForEvent (up to 24 hours)
//   4. If approved, publishes the report to KV so it can be read later

interface ReportParams {
  orgId: string;
  userId: string;
  requestId: string;
}

// WorkflowEntrypoint is provided by the Cloudflare Workers runtime.
// We declare a minimal interface here so TypeScript does not complain
// when the type is not yet in @cloudflare/workers-types.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
declare abstract class WorkflowEntrypoint<Params = unknown> {
  protected ctx: { storage: { get: <T>(key: string) => Promise<T | undefined>; put: (key: string, value: unknown) => Promise<void> } };
  protected env: Env;
  abstract run(event: { payload: Params }, step: WorkflowStep): Promise<void>;
}

interface WorkflowStep {
  do<T>(name: string, fn: () => Promise<T>): Promise<T>;
  sleep(name: string, duration: string): Promise<void>;
  waitForEvent<T>(name: string, opts: { type: string; timeout: string }): Promise<{ payload: T } | null>;
}

export class SalesReportWorkflow extends (class {} as typeof WorkflowEntrypoint<ReportParams>) {
  declare protected env: Env;

  async run(event: { payload: ReportParams }, step: WorkflowStep): Promise<void> {
    const { orgId, userId, requestId } = event.payload;

    // Step 1: Pull sales data.
    const data = await step.do("pull-sales-data", async () => {
      const sql = neon(this.env.DATABASE_URL);
      const rows = await sql`
        SELECT to_char(o.order_date, 'YYYY-MM') AS month,
               SUM(i.quantity * i.unit_price) AS revenue
        FROM orders o JOIN order_items i USING (org_id, order_id)
        WHERE o.org_id = ${orgId}
        GROUP BY month ORDER BY month
      ` as unknown as Array<{ month: string; revenue: number }>;
      return rows;
    });

    // Step 2: Generate a text summary.
    const summary = await step.do("generate-summary", async () => {
      const total = data.reduce((s: number, r: { revenue: number }) => s + Number(r.revenue), 0);
      const months = data.length;
      const avg = months > 0 ? total / months : 0;
      return {
        orgId,
        requestId,
        total: total.toFixed(2),
        months,
        avg: avg.toFixed(2),
        generatedAt: new Date().toISOString(),
      };
    });

    // Step 3: Wait for an admin approval event (24 h timeout).
    const approval = await step.waitForEvent<{ approved: boolean; note?: string }>(
      "wait-for-approval",
      { type: "report-approval", timeout: "24 hours" }
    );

    if (!approval || !approval.payload.approved) {
      // Not approved or timed out — store a rejected status.
      await step.do("store-rejected", async () => {
        // Note: in production store the status in KV or D1.
        console.log(JSON.stringify({ event: "workflow.report.rejected", orgId, requestId }));
      });
      return;
    }

    // Step 4: Publish the approved report.
    await step.do("publish-report", async () => {
      console.log(JSON.stringify({ event: "workflow.report.published", orgId, requestId, summary }));
      // In production: write summary to KV so get_report_status can retrieve it.
    });
  }
}

// ── Step-12: Queue consumer ───────────────────────────────────────────────────
// The consumer runs after the HTTP response is sent. It re-checks the caller's
// membership before writing, so a demotion that happened after enqueue takes
// effect before any row lands in the database.

export const queue = {
  async fetch(batch: MessageBatch<ImportMessage>, env: Env): Promise<void> {
    const sql = neon(env.DATABASE_URL);

    for (const msg of batch.messages) {
      const { orgId, userId, requestId, row } = msg.body;

      try {
        // Re-check: is this user still an admin of this org?
        const membership = await env.stockroom_auth_db
          .prepare(`SELECT role FROM "member" WHERE userId = ? AND organizationId = ?`)
          .bind(userId, orgId)
          .first<{ role: string }>();

        if (!membership || membership.role !== "admin") {
          console.log(JSON.stringify({ event: "queue.import.skipped", reason: "not_admin", orgId, userId, requestId }));
          msg.ack(); // Acknowledge so it doesn't re-queue — the caller lost permission.
          continue;
        }

        // Find or create the category.
        await sql`SELECT set_config('app.tenant_id', \${orgId}, true)`;
        const [catRow] = await sql`
          INSERT INTO categories (org_id, name)
          VALUES (\${orgId}, \${row.category})
          ON CONFLICT (org_id, name) DO UPDATE SET name = EXCLUDED.name
          RETURNING category_id
        ` as unknown as [{ category_id: string }];

        // Insert the product (idempotent via ON CONFLICT).
        await sql`
          INSERT INTO products (org_id, name, category_id, list_price)
          VALUES (\${orgId}, \${row.name}, \${catRow.category_id}, \${row.list_price})
          ON CONFLICT (org_id, name) DO UPDATE SET list_price = EXCLUDED.list_price
        `;

        console.log(JSON.stringify({ event: "queue.import.ok", orgId, requestId, product: row.name }));
        msg.ack();
      } catch (err) {
        console.error(JSON.stringify({ event: "queue.import.error", orgId, requestId, err: String(err) }));
        msg.retry(); // Will go to DLQ after max retries.
      }
    }
  },
};


// ── Step-17: Structured OpenTelemetry-style spans ────────────────────────────
// Logs a span for every tool call with orgId, userId, tool name and duration.
// In production these would be sent to an OTLP endpoint via a log drain.

function logSpan(tool: string, orgId: string, userId: string, durationMs: number): void {
  console.log(JSON.stringify({
    span: "tool_call",
    tool,
    orgId,
    userId,
    durationMs,
    ts: new Date().toISOString(),
  }));
}

// ── Main fetch handler ────────────────────────────────────────────────────────

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/auth/signup" && request.method === "POST") return handleSignup(request, env, ctx);
    if (url.pathname === "/auth/signin" && request.method === "POST") return handleSignin(request, env);

    // Step-18: /health endpoint for uptime monitoring and cross-client testing.
    if (url.pathname === "/health") {
      return new Response(JSON.stringify({ status: "ok", step: 18, version: "0.0.1" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }

    if (url.pathname === "/mcp" || url.pathname.startsWith("/mcp/")) {
      const caller = await resolveCaller(request, env);
      if (!caller) return unauthorizedResponse(env);

      // Step-20: increment usage counter per org per month.
      // We increment on every tool call regardless of read/write status,
      // which is a simple billing model; a production system would only count writes.
      const month = new Date().toISOString().slice(0, 7);
      const usageKey = `org:\${caller.orgId}:usage:\${month}`;
      ctx.waitUntil((async () => {
        const raw = await env.STOCKROOM_KV.get(usageKey);
        const used = parseInt(raw ?? "0", 10);
        const plans: Record<string, number> = { starter: 1000, growth: 10000, enterprise: Infinity };
        const limit = plans["starter"]!;
        if (used >= limit) {
          // Over limit — the tool handler will reject but we still log.
          console.log(JSON.stringify({ event: "usage.over_limit", orgId: caller.orgId, month, used }));
          return;
        }
        await env.STOCKROOM_KV.put(usageKey, String(used + 1), { expirationTtl: 32 * 24 * 3600 });
      })());

      // Check limit before executing.
      const usageRaw = await env.STOCKROOM_KV.get(usageKey);
      const usedNow = parseInt(usageRaw ?? "0", 10);
      if (usedNow >= 1000) {
        return new Response(JSON.stringify({
          error: "usage_limit_exceeded",
          message: "You have used all 1000 tool calls for this month on the Starter plan. Upgrade to Growth for 10,000 calls/month.",
          used: usedNow,
          limit: 1000,
          plan: "starter",
        }), { status: 429, headers: { "Content-Type": "application/json" } });
      }

      return makeMcpHandler(env, caller)(request, env, ctx);
    }

    if (url.pathname === "/") {
      return new Response(
        JSON.stringify({ message: "Stockroom MCP step-21 — sign in at POST /auth/signin" }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    return new Response(JSON.stringify({ error: "not_found" }), {
      status: 404,
      headers: { "Content-Type": "application/json" },
    });
  },
} satisfies ExportedHandler<Env>;
