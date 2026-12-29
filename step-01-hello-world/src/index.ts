import { createMcpHandler } from "agents/mcp/server";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

// Handler is created once at module level (stateless — no request data here)
const handler = createMcpHandler(
  (_request) => {
    // A fresh McpServer is built for every request
    const server = new McpServer({
      name: "learn-mcp-step-01",
      version: "0.0.1",
    });

    // Tool 1: greet — takes a name, returns a greeting
    server.tool(
      "greet",
      "Return a friendly greeting for the given name.",
      { name: z.string().min(1).describe("The name to greet") },
      async ({ name }) => ({
        content: [{ type: "text", text: `Hello, ${name}! Welcome to Stockroom MCP.` }],
      })
    );

    // Tool 2: get_time — returns current time, optionally in a timezone
    server.tool(
      "get_time",
      "Return the current date and time, optionally in a given IANA timezone (e.g. Asia/Karachi).",
      { timezone: z.string().optional().describe("IANA timezone name, e.g. Asia/Karachi") },
      async ({ timezone }) => {
        const tz = timezone ?? "UTC";
        const now = new Date().toLocaleString("en-US", { timeZone: tz, dateStyle: "full", timeStyle: "long" });
        return {
          content: [{ type: "text", text: `Current time in ${tz}: ${now}` }],
        };
      }
    );

    return server;
  }
);

export default {
  fetch: handler,
} satisfies ExportedHandler;
