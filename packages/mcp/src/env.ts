import { RumikClient, localError } from "@rumik/agent-sdk";

/**
 * The client an MCP host starts the server with. The host passes the key in the server's
 * environment (`RUMIK_URL`, `RUMIK_API_KEY`), so nothing is read from disk and no secret is printed.
 */
export function clientFromEnv(
  env: Record<string, string | undefined>,
  options: { fetch?: typeof fetch } = {},
): RumikClient {
  const url = env.RUMIK_URL?.trim();
  const apiKey = env.RUMIK_API_KEY?.trim();
  if (url === undefined || url === "" || apiKey === undefined || apiKey === "") {
    throw localError(
      "Set RUMIK_URL (the Rumik site, such as https://acme.rumik.app) and RUMIK_API_KEY (a key from Settings > Agents) in the MCP server's environment.",
      { field: "RUMIK_API_KEY", reason: "missing" },
    );
  }
  return new RumikClient({
    baseUrl: url,
    apiKey,
    client: "mcp",
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
  });
}
