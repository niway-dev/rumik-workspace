import { expect, test } from "../src/fixtures";

const WAITING = "Offline — 1 change waiting";

test("an issue created offline reaches the server once the connection is back", async ({
  workspace,
  open,
}) => {
  await workspace.createIssue("Already here");
  const ada = await open(workspace.owner);
  await ada.openBoard("Already here");

  await ada.network.goOffline();
  await ada.createIssue("Written on a plane");

  await expect(ada.card("Written on a plane")).toContainText("Not synced yet");
  await expect(ada.status(WAITING)).toBeVisible();
  expect(await workspace.serverTitles()).toEqual(["Already here"]);

  await ada.network.goOnline();

  await expect(ada.status("Synced")).toBeVisible();
  await expect(ada.card("Written on a plane")).toContainText("ACM-2");
  expect(await workspace.serverTitles()).toEqual(["Already here", "Written on a plane"]);
});

test("offline work survives closing the tab", async ({ workspace, open }) => {
  await workspace.createIssue("Already here");
  const ada = await open(workspace.owner);
  await ada.openBoard("Already here");
  await ada.network.goOffline();
  await ada.createIssue("Written on a plane");
  await expect(ada.status(WAITING)).toBeVisible();

  await ada.page.close();
  await ada.network.goOnline();
  const reopened = await ada.newTab();
  await reopened.openBoard("Written on a plane");

  await expect(reopened.card("Written on a plane")).toContainText("ACM-2");
  expect(await workspace.serverTitles()).toEqual(["Already here", "Written on a plane"]);
});

test("a change whose answer was lost is not applied twice", async ({ workspace, open }) => {
  await workspace.createIssue("Already here");
  const ada = await open(workspace.owner);
  await ada.openBoard("Already here");

  const answerLost = ada.network.loseAnswerTo("issues:createIssue");
  await ada.createIssue("Sent in a tunnel");
  await answerLost;
  // The server has it and this browser does not know. Closing the tab also drops the Convex
  // client, which would repeat its own request: only the stored queue can send the change again.
  expect(await workspace.serverTitles()).toEqual(["Already here", "Sent in a tunnel"]);
  await expect(ada.card("Sent in a tunnel")).toContainText("Not synced yet");
  await ada.page.close();

  await ada.network.goOnline();
  const resent = ada.network.nextCallOf("issues:createIssue");
  const reopened = await ada.newTab();
  await reopened.openBoard("Sent in a tunnel");
  await resent;

  await expect(reopened.status("Synced")).toBeVisible();
  await expect(reopened.card("Sent in a tunnel")).toHaveCount(1);
  expect(await workspace.serverTitles()).toEqual(["Already here", "Sent in a tunnel"]);
});

test("edits made apart to different fields both survive", async ({ workspace, open }) => {
  await workspace.createIssue("Old title");
  const bob = await workspace.addMember("Bob");
  const [ada, bobs] = await Promise.all([open(workspace.owner), open(bob)]);
  await Promise.all([ada.openBoard("Old title"), bobs.openBoard("Old title")]);

  await ada.network.goOffline();
  await ada.renameIssue("Old title", "Title from Ada");
  const peek = await bobs.openIssue("Old title");
  await peek.getByRole("combobox", { name: /^Priority/ }).click();
  await bobs.page.getByRole("option", { name: "Urgent" }).click();
  await expect(bobs.card("Old title").getByRole("img", { name: "Priority: Urgent" })).toBeVisible();
  await expect(bobs.status("Synced")).toBeVisible();

  await ada.network.goOnline();

  for (const client of [ada, bobs]) {
    const card = client.card("Title from Ada");
    await expect(card).toBeVisible();
    await expect(card.getByRole("img", { name: "Priority: Urgent" })).toBeVisible();
  }
  expect(await workspace.serverIssues()).toMatchObject([{ title: "Title from Ada", priority: 1 }]);
});

test("a second tab keeps syncing after the tab that led is closed", async ({ workspace, open }) => {
  await workspace.createIssue("Already here");
  const first = await open(workspace.owner);
  await first.openBoard("Already here");
  const second = await first.newTab();
  await second.openBoard("Already here");

  await second.createIssue("From the second tab");
  await expect(first.card("From the second tab")).toContainText("ACM-2");

  await first.page.close();
  await second.createIssue("After the handover");

  await expect(second.card("After the handover")).toContainText("ACM-3");
  await expect(second.status("Synced")).toBeVisible();
  expect(await workspace.serverTitles()).toEqual([
    "After the handover",
    "Already here",
    "From the second tab",
  ]);
});
