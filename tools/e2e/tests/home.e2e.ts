import { api } from "@rumik/convex-api/convex/_generated/api.js";
import { newLogicalId } from "@rumik/domain/scope";
import { expect, test } from "../src/fixtures";

test("a tall issue scrolls in the peek opened from Home", async ({ workspace, open }) => {
  const { owner, id: workspaceId, teamId } = workspace;
  const [me] = await owner.convex.query(api.members.listMembers, { workspaceId });
  await owner.convex.mutation(api.issues.createIssue, {
    workspaceId,
    operationId: newLogicalId(),
    issueId: newLogicalId(),
    teamId,
    title: "Tall issue",
    assigneeMemberId: me!.memberId,
  });
  const ada = await open(owner);
  await ada.page.setViewportSize({ width: 900, height: 600 });
  await ada.page.goto(`/w/${workspace.slug}?filter=assigned`);
  await ada.page.getByRole("button", { name: "Tall issue", exact: true }).click();
  const peek = ada.page.getByRole("complementary", { name: "Issue peek" });
  const comment = peek.getByRole("button", { name: "Comment", exact: true });
  await expect(comment).not.toBeInViewport();

  await peek.getByLabel("Title", { exact: true }).hover();
  await ada.page.mouse.wheel(0, 2000);

  await expect(comment).toBeInViewport();
});

test("the greeting stays readable in Home's header on a narrow screen", async ({
  workspace,
  open,
}) => {
  const ada = await open(workspace.owner);
  await ada.page.setViewportSize({ width: 390, height: 800 });
  await ada.page.goto(`/w/${workspace.slug}`);
  const greeting = ada.page.getByRole("heading", { level: 1 });
  await expect(greeting).toContainText("Ada");

  expect(await greeting.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  await expect(greeting).toBeVisible();
});
