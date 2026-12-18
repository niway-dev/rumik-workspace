import { RumikClient } from "@rumik/agent-sdk";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { TOOLS, runTool } from "./tools";
import { VERSION } from "./version";

/** The MCP server over a client; the caller picks the transport (stdio in `bin.ts`). */
export function createServer(client: RumikClient): McpServer {
  const server = new McpServer(
    { name: "rumik", version: VERSION },
    {
      instructions:
        "Rumik is the team's workspace for issues and documents. Everything is Markdown and keys such as CORE-11 and DOC-3. Read before you write: rumik_issue_get and rumik_doc_get print the revision a change needs. Take the lease with rumik_issue_start before you work on an issue, and release it when done.",
    },
  );
  for (const spec of TOOLS) {
    server.registerTool(
      spec.name,
      {
        title: spec.title,
        description: spec.description,
        inputSchema: spec.input,
        annotations: { readOnlyHint: spec.readOnly, openWorldHint: false },
      },
      async (args: Record<string, unknown>) => {
        const result = await runTool(client, spec, args);
        return {
          content: [{ type: "text" as const, text: result.text }],
          ...(result.isError === true ? { isError: true } : {}),
        };
      },
    );
  }
  return server;
}
