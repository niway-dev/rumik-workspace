import { api } from "@rumik/convex-api/convex/_generated/api.js";
import { newLogicalId } from "@rumik/domain/scope";
import { expect, test } from "../src/fixtures";
import type { Member } from "../src/member";

test("a member who loses the team offline cannot write to it, and keeps what they typed", async ({
  workspace,
  open,
}) => {
  const issueId = await workspace.createIssue("Team secret");
  const bob = await workspace.addMember("Bob");
  const bobs = await open(bob);
  await bobs.openBoard("Team secret");

  await bobs.network.goOffline();
  await bobs.renameIssue("Team secret", "Renamed by Bob");
  await workspace.removeFromTeam(bob);
  await bobs.network.goOnline();

  await expect(bobs.page.getByText("1 change needs attention")).toBeVisible();
  await expect(bobs.card("Renamed by Bob")).toHaveCount(0);
  await expect(bobs.card("Team secret")).toHaveCount(0);

  // This browser drops the change before sending it. A client that does not must be refused too.
  const pushAnyway = bob.convex.mutation(api.issues.updateIssue, {
    workspaceId: workspace.id,
    operationId: newLogicalId(),
    issueId,
    patch: { title: "Renamed by Bob" },
  });
  await expect(pushAnyway).rejects.toThrow();
  expect(await workspace.serverTitles()).toEqual(["Team secret"]);

  await bobs.page.getByText("1 change needs attention").click();
  const drawer = bobs.page.getByRole("dialog", { name: "Changes that need attention" });
  await expect(drawer).toContainText("Renamed by Bob");
});

test("a private doc is invisible to the team until it is published", async ({
  workspace,
  open,
}) => {
  const bob = await workspace.addMember("Bob");
  const [ada, bobs] = await Promise.all([open(workspace.owner), open(bob)]);
  await ada.page.goto(`/w/${workspace.slug}/docs`);
  await ada.page.getByRole("button", { name: /^Blank page/ }).click();
  await ada.page.getByLabel("Doc title").fill("Salary plan");
  await ada.page.getByLabel("Doc title").blur();
  await expect(ada.page.getByRole("button", { name: "Scope: Private" })).toBeVisible();
  await ada.page.waitForURL(/[?&]doc=/);
  const docUrl = ada.page.url();
  const docId = new URL(docUrl).searchParams.get("doc")!;
  const readAs = (member: Member) =>
    member.convex.query(api.docs.getDoc, { workspaceId: workspace.id, docId }).catch(() => null);
  // Without this, Bob could be refused only because the doc has not reached the server yet.
  await expect.poll(async () => (await readAs(workspace.owner))?.title).toBe("Salary plan");

  await bobs.page.goto(docUrl);
  await expect(bobs.page.getByText("Synced", { exact: true })).toBeVisible();
  await expect(bobs.page.getByText("Salary plan")).toHaveCount(0);
  expect(await readAs(bob)).toBeNull();

  await ada.page.getByRole("button", { name: "Scope: Private" }).click();
  await ada.page.getByRole("menuitemradio", { name: "Core" }).click();
  await ada.page.getByRole("alertdialog").getByRole("button", { name: "Publish" }).click();

  await expect(bobs.page.getByLabel("Doc title")).toHaveValue("Salary plan");
  expect(await readAs(bob)).not.toBeNull();
});

test("signing out leaves no local data, and asks first when changes are waiting", async ({
  workspace,
  open,
}) => {
  await workspace.createIssue("Already here");
  const ada = await open(workspace.owner);
  await ada.openBoard("Already here");
  const localFiles = () =>
    ada.page.evaluate(async () => {
      const files: string[] = [];
      const walk = async (folder: FileSystemDirectoryHandle, path: string) => {
        for await (const [name, handle] of folder.entries()) {
          if (handle instanceof FileSystemDirectoryHandle) await walk(handle, `${path}${name}/`);
          else files.push(`${path}${name}`);
        }
      };
      await walk(await navigator.storage.getDirectory(), "");
      return files;
    });
  const askToSignOut = async () => {
    await ada.page.getByRole("button", { name: "Account" }).click();
    await ada.page.getByRole("menuitem", { name: "Sign out" }).click();
  };
  expect(await localFiles()).not.toEqual([]);

  await ada.network.goOffline();
  await ada.createIssue("Not sent yet");
  let warning = "";
  ada.page.once("dialog", async (dialog) => {
    warning = dialog.message();
    await dialog.dismiss();
  });
  await askToSignOut();
  await expect.poll(() => warning).toContain("1 change");
  await expect(ada.card("Not sent yet")).toBeVisible();

  await ada.network.goOnline();
  await expect(ada.status("Synced")).toBeVisible();

  await askToSignOut();

  await ada.page.waitForURL("**/auth/login");
  expect(await localFiles()).toEqual([]);
});
