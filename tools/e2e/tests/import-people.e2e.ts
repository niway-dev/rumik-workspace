import { readFile } from "node:fs/promises";
import { api } from "@rumik/convex-api/convex/_generated/api.js";
import { PEOPLE_NOTICE_VERSION } from "@rumik/domain/people";
import { newLogicalId } from "@rumik/domain/scope";
import { CONVEX_SITE_URL, FUNCTION_LOG } from "../src/config";
import { expect, test } from "../src/fixtures";

// See docs/features/linear-importer.md, "Consent".

test("a broken import.record leaves no imported email in the deployment's logs", async ({
  workspace,
}) => {
  const convex = workspace.owner.convex;
  const ids = { workspaceId: workspace.id };
  const { agentId } = await convex.mutation(api.agents.createAgent, { ...ids, name: "Importer" });
  const { key } = await convex.mutation(api.agents.mintAgentKey, {
    ...ids,
    agentId,
    scopes: ["publish", "people:import"],
    peopleNoticeVersion: PEOPLE_NOTICE_VERSION,
  });
  const email = `nadia-${newLogicalId()}@outside.example`;
  const person = { externalId: "user-nadia", name: "Nadia Orrin", email };
  const record = async (extra: Record<string, unknown>) => {
    const response = await fetch(`${CONVEX_SITE_URL}/agent/v1/import.record`, {
      method: "POST",
      headers: { authorization: `Bearer ${key}` },
      body: JSON.stringify({
        operationId: newLogicalId(),
        teamKey: workspace.teamKey,
        importSource: "linear",
        issues: [],
        people: [person],
        ...extra,
      }),
    });
    expect(response.status).toBe(400);
    expect(await response.text()).not.toContain(email);
  };

  await record({ surprise: email });
  await record({ operationId: undefined });
  // Keep this call last: docs/features/linear-importer.md, "Consent".
  await record({ importSource: "unknown" });

  await expect
    .poll(async () => await readFile(FUNCTION_LOG, "utf8"))
    .toContain('importSource must be \\"linear\\"');
  expect(await readFile(FUNCTION_LOG, "utf8")).not.toContain(email);
});
