import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { AppId } from "../../lib/navigation/areas";
import { currentOs, shortcutKeysLabel } from "../../lib/shortcuts/registry";
import { Rail } from "./rail";
import type { NewMenuProps } from "./new-menu";

const teams = [
  { id: "t1", label: "Engineering" },
  { id: "t2", label: "Design" },
];

function mount(
  app: AppId,
  extra: Partial<Omit<NewMenuProps, "app" | "trigger">> = {},
  handlers: { desktopOnly?: boolean } = {},
) {
  const onIssue = vi.fn();
  const onDoc = vi.fn();
  const onNote = vi.fn();
  const onRecord = vi.fn();
  render(
    <Rail
      app={app}
      area="home"
      resolve={() => ({})}
      newMenu={{
        teams,
        onIssue,
        onDoc,
        ...(handlers.desktopOnly === true ? { onNote, onRecord } : {}),
        ...extra,
      }}
    />,
  );
  return { onIssue, onDoc, onNote, onRecord, user: userEvent.setup() };
}

const openMenu = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getByTestId("rail-new"));
  return await screen.findByRole("menu");
};

const itemNames = () => screen.getAllByRole("menuitem").map((item) => item.textContent ?? "");

describe("the rail's New menu", () => {
  it("opens from the New button and lists Issue and Doc on the web", async () => {
    const { user } = mount("web", { contextTeamId: "t1" });
    expect(screen.queryByRole("menu")).toBeNull();
    await openMenu(user);
    expect(itemNames()).toEqual(["IssueYoursC", "DocA private draft until you publish it"]);
  });

  it("lists Issue, Doc, Note and Record a meeting on the desktop", async () => {
    const { user } = mount("desktop", { contextTeamId: "t1" }, { desktopOnly: true });
    await openMenu(user);
    expect(screen.getAllByRole("menuitem").map((item) => item.getAttribute("data-testid"))).toEqual(
      ["new-issue", "new-doc", "new-note", "new-record"],
    );
    expect(within(screen.getByTestId("new-issue")).getByText("Yours")).toBeVisible();
    expect(
      within(screen.getByTestId("new-doc")).getByText("A private draft until you publish it"),
    ).toBeVisible();
    expect(within(screen.getByTestId("new-note")).getByText("Only you can see it")).toBeVisible();
    expect(
      within(screen.getByTestId("new-record")).getByText("A new note that is already recording"),
    ).toBeVisible();
  });

  it("lets the app say Yours, in this sprint under Issue", async () => {
    const { user } = mount("web", {
      contextTeamId: "t1",
      issueNote: "Yours, in this sprint",
    });
    await openMenu(user);
    expect(
      within(screen.getByTestId("new-issue")).getByText("Yours, in this sprint"),
    ).toBeVisible();
  });

  it("shows the key hints from the catalog for the running app", async () => {
    const web = mount("web", { contextTeamId: "t1" });
    await openMenu(web.user);
    expect(
      within(screen.getByTestId("new-issue")).getByText(
        shortcutKeysLabel("createIssue", "web", currentOs())!,
      ),
    ).toBeVisible();
    expect(within(screen.getByTestId("new-doc")).queryByText(/^[A-Z]$/)).toBeNull();
  });

  it("shows the New note key on the desktop, read from the catalog", async () => {
    const { user } = mount("desktop", { contextTeamId: "t1" }, { desktopOnly: true });
    await openMenu(user);
    expect(
      within(screen.getByTestId("new-note")).getByText(
        shortcutKeysLabel("newNote", "desktop", currentOs())!,
      ),
    ).toBeVisible();
  });

  it("offers Note on the web when handed its handler, and never Record a meeting", async () => {
    const { user, onNote } = mount("web", { contextTeamId: "t1" }, { desktopOnly: true });
    await openMenu(user);
    expect(screen.getByTestId("new-note")).toBeInTheDocument();
    expect(screen.queryByTestId("new-record")).toBeNull();
    await user.click(screen.getByTestId("new-note"));
    expect(onNote).toHaveBeenCalledTimes(1);
  });

  it("creates the issue in the team on screen", async () => {
    const { user, onIssue } = mount("web", { contextTeamId: "t2" });
    await openMenu(user);
    await user.click(screen.getByTestId("new-issue"));
    expect(onIssue).toHaveBeenCalledWith("t2");
  });

  it("asks for a team when the member has several and none is on screen", async () => {
    const { user, onIssue } = mount("web", { contextTeamId: null });
    await openMenu(user);
    await user.click(screen.getByTestId("new-issue"));
    expect(onIssue).not.toHaveBeenCalled();
    await user.keyboard("{ArrowRight}");
    const choice = await screen.findByText("Which team?");
    expect(
      within(choice.closest("[role=menu]") as HTMLElement).getAllByRole("menuitem"),
    ).toHaveLength(2);
    // The keyboard path: a pointer leaving the Issue row closes the submenu in jsdom, which has
    // no layout for the safe triangle a real pointer travels through.
    // Focus the row itself: arrow presses sent before the submenu has taken focus are lost under load.
    (await screen.findByTestId("new-issue-team-t2")).focus();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(onIssue).toHaveBeenCalledWith("t2"));
  });

  it("uses the only team without asking", async () => {
    const { user, onIssue } = mount("web", { teams: [teams[0]!], contextTeamId: null });
    await openMenu(user);
    await user.click(screen.getByTestId("new-issue"));
    expect(onIssue).toHaveBeenCalledWith("t1");
  });

  it("disables Issue for a member with no team", async () => {
    const { user, onIssue } = mount("web", { teams: [] });
    await openMenu(user);
    const issue = screen.getByTestId("new-issue");
    expect(issue).toHaveAttribute("aria-disabled", "true");
    expect(issue).toHaveTextContent("Join a team to create issues");
    await user.click(issue);
    expect(onIssue).not.toHaveBeenCalled();
  });

  it("runs Doc, Note and Record", async () => {
    const { user, onDoc, onNote, onRecord } = mount(
      "desktop",
      { contextTeamId: "t1" },
      { desktopOnly: true },
    );
    for (const [id, spy] of [
      ["new-doc", onDoc],
      ["new-note", onNote],
      ["new-record", onRecord],
    ] as const) {
      await openMenu(user);
      await user.click(screen.getByTestId(id));
      expect(spy).toHaveBeenCalledTimes(1);
    }
  });

  it("can be opened from outside, by its shortcut", () => {
    render(
      <Rail
        app="web"
        area="home"
        resolve={() => ({})}
        newMenu={{ teams, onIssue: vi.fn(), onDoc: vi.fn(), open: true, onOpenChange: vi.fn() }}
      />,
    );
    expect(screen.getByRole("menu")).toBeInTheDocument();
  });
});
