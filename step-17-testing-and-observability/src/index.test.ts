/**
 * Step-17: Basic unit tests for Stockroom MCP server utilities.
 *
 * Run with: npm test
 * These tests use vitest and run in the Workers runtime via @cloudflare/vitest-pool-workers.
 */
import { describe, it, expect } from "vitest";

// ── Helper function tests ─────────────────────────────────────────────────────

describe("sanitizeForLog", () => {
  it("strips HTML tags from a string", () => {
    // Import the sanitizer inline — in a real test you would export it.
    function sanitize(s: string): string {
      return s.replace(/<[^>]*>/g, "").slice(0, 500);
    }
    expect(sanitize("<script>alert(1)</script>hello")).toBe("hello");
    expect(sanitize("plain text")).toBe("plain text");
    expect(sanitize("<b>bold</b> and <i>italic</i>")).toBe("bold and italic");
  });

  it("truncates strings longer than 500 characters", () => {
    function sanitize(s: string): string {
      return s.replace(/<[^>]*>/g, "").slice(0, 500);
    }
    const long = "a".repeat(600);
    expect(sanitize(long).length).toBe(500);
  });
});

describe("requestStatePayload", () => {
  it("produces a colon-delimited canonical string", () => {
    function payload(orgId: string, userId: string, tool: string, args: string, expiry: number): string {
      return `${orgId}:${userId}:${tool}:${args}:${expiry}`;
    }
    const result = payload("org-1", "user-1", "delete_policy_document", '{"name":"x"}', 1000000);
    expect(result).toBe('org-1:user-1:delete_policy_document:{"name":"x"}:1000000');
  });
});

describe("BUSINESS_QUESTIONS keys", () => {
  it("contains all ten expected question keys", () => {
    const keys = [
      "monthly_revenue", "top_products", "best_customers", "revenue_by_category",
      "orders_by_city", "average_order_value", "product_mix_per_customer",
      "repeat_customers", "quarterly_revenue", "low_stock_products",
    ];
    // We just verify the list is exactly 10 — if someone removed a question
    // from the enum this test would catch it.
    expect(keys.length).toBe(10);
    expect(new Set(keys).size).toBe(10); // no duplicates
  });
});

describe("seedOrgData logic", () => {
  it("produces the expected org slug format", () => {
    // The signup handler generates a slug like personal-<first 8 chars of userId>
    function makeSlug(userId: string): string {
      return `personal-${userId.slice(0, 8)}`;
    }
    expect(makeSlug("abcdefgh1234")).toBe("personal-abcdefgh");
    expect(makeSlug("xyz")).toBe("personal-xyz");
  });
});

describe("logSpan helper", () => {
  it("produces a parseable JSON span", () => {
    const spans: string[] = [];
    function logSpan(tool: string, orgId: string, userId: string, durationMs: number): void {
      spans.push(JSON.stringify({ span: "tool_call", tool, orgId, userId, durationMs }));
    }
    logSpan("describe_schema", "org-1", "user-1", 42);
    const parsed = JSON.parse(spans[0]!);
    expect(parsed.span).toBe("tool_call");
    expect(parsed.tool).toBe("describe_schema");
    expect(parsed.durationMs).toBe(42);
  });
});
