import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expectNoAxeViolations } from "@rumik/web-ui/testing";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ROWS, panelOf, railButton, renderShell, row, seedStore } from "./harness";

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.scrollIntoView = () => {};
});
beforeEach(() => localStorage.clear());

const USER_SCOPE = "user:m1";
const SCOPES = ["ws", "team:t1", "team:t2", USER_SCOPE];

/** The replica of a member whose `user:` scope is downloaded, with a `memberPrefs` row. */
const seedMember = (cursors?: string[], prefs: Record<string, unknown> = {}) =>
  seedStore({
    scopes: SCOPES,
    ...(cursors === undefined ? {} : { cursors }),
    rows: [...ROWS, row("memberPrefs", "m1", USER_SCOPE, { memberId: "m1", ...prefs })],
  });

/** This week opens My day from the command menu; its panel then lists Today. */
const openHomeRow = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
  await railButton("home");
  await user.keyboard("{Control>}k{/Control}");
  await user.click(await screen.findByRole("option", { name: /This week/ }));
  await user.click(
    await within(await panelOf("home")).findByRole("button", { name: new RegExp(`^${name}`) }),
  );
};

describe("Today and This week on the desktop", () => {
  it("has no axe violations", async () => {
    const user = userEvent.setup();
    await renderShell({ store: await seedMember() });
    await openHomeRow(user, "Today");
    await screen.findByRole("button", { name: "Fix login redirect" });
    await expectNoAxeViolations(document.body);
  });

  it("opens from the sidebar and lists the viewer's issues (AC17)", async () => {
    const user = userEvent.setup();
    await renderShell({ store: await seedMember() });

    await openHomeRow(user, "Today");

    expect(await screen.findByRole("heading", { level: 1, name: "Today" })).toBeInTheDocument();
    // `Fix login redirect` is the viewer's, started, with no date: it is in progress, so Today.
    expect(await screen.findByRole("button", { name: "Fix login redirect" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Write the docs" })).toBeNull();
  });

  it("opens the issue in its team's peek", async () => {
    const user = userEvent.setup();
    await renderShell({ store: await seedMember() });
    await openHomeRow(user, "Today");

    await user.click(await screen.findByRole("button", { name: "Fix login redirect" }));

    const peek = await screen.findByRole("complementary", { name: "Issue peek" });
    expect(within(peek).getByDisplayValue("Fix login redirect")).toBeInTheDocument();
  });

  it("says it is syncing, never an empty list, until the user scope has a cursor (AC16)", async () => {
    await renderShell({
      landing: { location: { kind: "my-day", view: "this-week" } },
      store: await seedMember(["ws", "team:t1", "team:t2"]),
    });
    expect(await screen.findByText("Syncing your workspace")).toBeInTheDocument();
    expect(screen.queryByText(/Nothing is planned/)).toBeNull();
  });
});

describe("the preferences card in Settings (AC26)", () => {
  it("writes the week start to memberPrefs", async () => {
    const user = userEvent.setup();
    const { engine } = await renderShell({ store: await seedMember() });
    await user.click(await railButton("settings"));

    await user.click(await screen.findByRole("button", { name: /^Week starts on:/ }));
    await user.click(await screen.findByRole("menuitemradio", { name: "Sunday" }));

    await waitFor(() => expect(engine.write).toHaveBeenCalledTimes(1));
    expect(
      (engine.write as unknown as { mock: { calls: unknown[][] } }).mock.calls[0]![0],
    ).toMatchObject({
      fn: "memberPrefs:updateMemberPrefs",
      scopeKey: USER_SCOPE,
      args: { weekStartsOn: 7 },
    });
  });
});

describe("the sync footer after a restart (AC24)", () => {
  it("shows the stored time while offline", async () => {
    await renderShell({
      status: { state: "offline", lastSyncedAt: Date.now() - 5 * 60_000 },
    });
    expect(await screen.findByText("Last synced 5 min ago")).toBeInTheDocument();
  });

  it("says never synced when this device has no stored time", async () => {
    await renderShell({ status: { state: "error", lastSyncedAt: null } });
    expect(await screen.findByText("Never synced on this device")).toBeInTheDocument();
  });

  it("shows no line while synced", async () => {
    await renderShell({ status: { state: "idle", lastSyncedAt: Date.now() } });
    await screen.findByRole("button", { name: "Fix login redirect" });
    expect(screen.queryByText(/Last synced|Never synced/)).toBeNull();
  });
});
