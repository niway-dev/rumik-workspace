import { api } from "@rumik/convex-api/convex/_generated/api.js";
import { newLogicalId } from "@rumik/domain/scope";
import { expect, test } from "../src/fixtures";

test("the Documents header does not overlap itself in a narrow window", async ({
  workspace,
  open,
}) => {
  const { owner, id: workspaceId, teamId } = workspace;
  const docId = newLogicalId();
  await owner.convex.mutation(api.docs.createDoc, {
    workspaceId,
    operationId: newLogicalId(),
    docId,
    scopeKey: `team:${teamId}`,
    title: "Narrow spec",
  });
  await owner.convex.mutation(api.issues.createIssue, {
    workspaceId,
    operationId: newLogicalId(),
    issueId: newLogicalId(),
    teamId,
    title: "Narrow issue",
    specDocId: docId,
  });

  const ada = await open(owner);
  await ada.page.setViewportSize({ width: 560, height: 800 });
  await ada.openBoard("Narrow issue");
  const peek = await ada.openIssue("Narrow issue");
  const section = peek.getByRole("region", { name: "Documents" });
  await expect(section.getByText("Narrow spec")).toBeVisible();
  const add = section.getByRole("button", { name: "Add document" });
  await expect(add).toBeEnabled();

  const count = (await section.getByText("1", { exact: true }).boundingBox())!;
  const button = (await add.boundingBox())!;
  const overlaps =
    button.x < count.x + count.width &&
    count.x < button.x + button.width &&
    button.y < count.y + count.height &&
    count.y < button.y + button.height;
  expect(overlaps).toBe(false);
});
