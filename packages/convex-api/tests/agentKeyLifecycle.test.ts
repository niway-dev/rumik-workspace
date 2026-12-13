import { describe, expect, it } from "vitest";
import { api } from "../convex/_generated/api";
import { newTest, seedWorkspace } from "./helpers";

/**
 * AC18 at the server: the calls the web's Settings → Agents screen makes (create, mint, list,
 * revoke) against the real `/agent/v1/*` route, so "revoked" is shown by the key's next call, not
 * by a row flag.
 */
describe("AC18: a key minted from the member functions works until it is revoked", () => {
  it("authenticates, lists by prefix without the secret, and is 401 after a revoke", async () => {
    const t = newTest();
    const s = await seedWorkspace(t);
    const w = { workspaceId: s.workspaceId };
    const alice = t.withIdentity(s.alice.identity);

    const { agentId } = await alice.mutation(api.agents.createAgent, {
      ...w,
      name: "Alice builder",
    });
    const minted = await alice.mutation(api.agents.mintAgentKey, {
      ...w,
      agentId,
      label: "laptop",
      scopes: ["read"],
      expiresInDays: 90,
    });
    expect(minted.key).toMatch(/^rmk_/);

    const whoami = (key: string) =>
      t.fetch("/agent/v1/agent.whoami", {
        method: "POST",
        headers: { authorization: `Bearer ${key}` },
        body: JSON.stringify({}),
      });

    const ok = await whoami(minted.key);
    expect(ok.status).toBe(200);

    // The list shows the prefix, scopes and expiry, never the key or its hash.
    const keys = await alice.query(api.agents.listAgentKeys, { ...w, agentId });
    expect(keys).toHaveLength(1);
    expect(keys[0]).toMatchObject({
      id: minted.keyId,
      keyPrefix: minted.keyPrefix,
      scopes: ["read"],
    });
    expect(JSON.stringify(keys)).not.toContain(minted.key);
    expect(keys[0]).not.toHaveProperty("keyHash");

    await alice.mutation(api.agents.revokeAgentKey, { ...w, agentId, keyId: minted.keyId });

    const dead = await whoami(minted.key);
    expect(dead.status).toBe(401);
    expect(dead.headers.get("www-authenticate")).toBe("Bearer");
    // A revoked key stays in the list, marked, so the member sees what happened to it.
    const after = await alice.query(api.agents.listAgentKeys, { ...w, agentId });
    expect(after[0].revokedAt).toEqual(expect.any(Number));
  });

  it("archiving the agent kills its keys too", async () => {
    const t = newTest();
    const s = await seedWorkspace(t);
    const w = { workspaceId: s.workspaceId };
    const alice = t.withIdentity(s.alice.identity);
    const { agentId } = await alice.mutation(api.agents.createAgent, { ...w, name: "Short lived" });
    const { key } = await alice.mutation(api.agents.mintAgentKey, {
      ...w,
      agentId,
      scopes: ["read"],
      expiresInDays: null,
    });
    await alice.mutation(api.agents.archiveAgent, { ...w, agentId });

    const response = await t.fetch("/agent/v1/agent.whoami", {
      method: "POST",
      headers: { authorization: `Bearer ${key}` },
      body: JSON.stringify({}),
    });
    expect(response.status).toBe(401);
  });
});
