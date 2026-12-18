#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { clientFromEnv } from "./env";
import { createServer } from "./server";

try {
  const server = createServer(clientFromEnv(process.env));
  await server.connect(new StdioServerTransport());
} catch (error) {
  // stdout carries the protocol, so a startup failure goes to stderr.
  process.stderr.write(`rumik-mcp: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
