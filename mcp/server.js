#!/usr/bin/env node
// Local (stdio) MCP server: the MCP client starts it on its own machine; the tools call the app's REST API.
// The app also serves the same tools over the network: POST <app>/api/mcp (routes/mcp.js).
import { McpServer }           from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z }                   from "zod";
import { fileURLToPath }       from "node:url";
import { createRequire }       from "node:module";

// Tool definitions shared with the app's HTTP endpoint (CommonJS, dependency-free)
const tools = createRequire(import.meta.url)("../app/backend/mcp-tools.js");
export const TOOL_RIGHTS = tools.TOOL_RIGHTS;
export const toolAllowed = tools.toolAllowed;

/** Permissions of the key (null when the server cannot be asked — then every tool is offered). */
export async function fetchPermissions(base, key) {
  try {
    const r = await fetch(`${base}/api/auth/key-info`, { headers: { "x-api-key": key } });
    return r.ok ? await r.json() : null;
  } catch { return null; }
}

// ---- Server factory (exported for testing) ----

export function buildServer(base, key, perms = null) {
  async function api(method, path, body) {
    const opts = { method, headers: { "x-api-key": key, "Content-Type": "application/json" } };
    if (body !== undefined) opts.body = JSON.stringify(body);
    const r    = await fetch(`${base}${path}`, opts);
    const data = await r.json();
    if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
    return data;
  }

  const server = new McpServer({ name: "kanban", version: "1.0.0" });
  tools.registerTools(server, { z, api, perms });
  return server;
}

// ---- Entry point (stdio) ----

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const BASE = process.env.KANBAN_URL || "http://localhost:3000";
  const KEY  = process.env.API_KEY || process.env.KANBAN_API_KEY;

  if (!KEY) {
    console.error("kanban-mcp: API_KEY or KANBAN_API_KEY environment variable is required");
    process.exit(1);
  }

  const perms = await fetchPermissions(BASE, KEY);
  const transport = new StdioServerTransport();
  await buildServer(BASE, KEY, perms).connect(transport);
}
