import { describe, expect, it } from "vitest";
import { clientFromEnv } from "../src/env";
import { BASE, KEY } from "./harness";

describe("clientFromEnv", () => {
  it("needs the URL and the key, and says where to get them", () => {
    expect(() => clientFromEnv({})).toThrow(/RUMIK_URL .* RUMIK_API_KEY/);
    expect(() => clientFromEnv({ RUMIK_URL: BASE })).toThrow(/Settings > Agents/);
    expect(() => clientFromEnv({ RUMIK_API_KEY: KEY })).toThrow();
  });

  it("builds a client that identifies itself as mcp", () => {
    const client = clientFromEnv({ RUMIK_URL: BASE, RUMIK_API_KEY: KEY });
    expect(client.transport.client).toBe("mcp");
  });
});
