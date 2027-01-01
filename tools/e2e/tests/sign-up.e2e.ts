import { newLogicalId } from "@rumik/domain/scope";
import { expect, test } from "../src/fixtures";
import { PASSWORD, verificationLink } from "../src/member";

test("a new person signs up, creates a workspace and lands in it with their first issue", async ({
  page,
}) => {
  const id = newLogicalId();
  const email = `nia-${id}@e2e.test`;
  const slug = `nia-${id.slice(-12)}`;

  await page.goto("/auth/signup");
  await page.getByLabel("Name").fill("Nia");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();

  await page.goto(await verificationLink(email));
  await page.getByRole("button", { name: "Get started" }).click();
  await page.getByLabel("Workspace name").fill("Nia Co");
  await page.getByLabel("URL").fill(slug);
  await page.getByLabel("Issue prefix").fill("NIA");
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Create workspace" }).click();
  await expect(page.locator("form").getByText("Step 4 of 11")).toBeVisible();

  // The steps after this one are optional, so a person can go straight to work.
  await page.goto(`/w/${slug}/team/CORE/issues`);
  await page.getByRole("button", { name: "New issue" }).click();
  await page.getByRole("dialog").getByLabel("Title").fill("My first issue");
  await page.getByRole("dialog").getByRole("button", { name: "Create issue" }).click();
  await expect(page.getByRole("group", { name: "NIA-1, My first issue" })).toBeVisible();
});
