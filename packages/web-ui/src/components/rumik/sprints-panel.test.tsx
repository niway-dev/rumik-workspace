import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { SprintsPanel, type SprintsPanelItem, type SprintsPanelProps } from "./sprints-panel";

const sprint = (over: Partial<SprintsPanelItem> & { id: string }): SprintsPanelItem => ({
  label: "Sprint 1",
  name: null,
  startsOn: "2026-12-07",
  endsOn: "2026-12-20",
  state: "active",
  issueCount: 0,
  nextLabel: null,
  ...over,
});

const setup = (over: Partial<SprintsPanelProps> = {}) => {
  const handlers = {
    onCreate: vi.fn(),
    onUpdate: vi.fn(),
    onArchive: vi.fn(),
    onClose: vi.fn(),
  };
  render(
    <SprintsPanel
      sprints={[
        sprint({ id: "s2", label: "Sprint 2", issueCount: 3, nextLabel: "Sprint 3" }),
        sprint({ id: "s3", label: "Sprint 3", state: "upcoming" }),
        sprint({ id: "s1", label: "Sprint 1", state: "closed" }),
      ]}
      zone="America/Lima"
      defaultDraft={{ name: null, startsOn: "2026-12-28", endsOn: "2027-01-10" }}
      canManage
      {...handlers}
      {...over}
    />,
  );
  return handlers;
};

describe("SprintsPanel", () => {
  it("lists open sprints before closed ones and names the zone", () => {
    setup();
    expect(screen.getByText("Sprints start and end in America/Lima.")).toBeInTheDocument();
    const rows = screen.getAllByRole("listitem").map((row) => row.textContent ?? "");
    expect(rows[0]).toContain("Sprint 2");
    expect(rows[0]).toContain("3 issues");
    expect(rows[2]).toContain("Sprint 1");
    expect(rows[2]).toContain("Closed");
  });

  it("asks before closing and says where the unfinished issues go", async () => {
    const user = userEvent.setup();
    const { onClose } = setup();
    const row = screen.getAllByRole("listitem")[0] as HTMLElement;
    await user.click(within(row).getByRole("button", { name: "Close sprint" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText("Close Sprint 2?")).toBeInTheDocument();
    expect(dialog).toHaveTextContent("move to Sprint 3");
    expect(onClose).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "Close sprint" }));
    expect(onClose).toHaveBeenCalledWith("s2");
  });

  it("says unfinished issues lose their sprint when none follows", async () => {
    const user = userEvent.setup();
    setup();
    const row = screen.getAllByRole("listitem")[1] as HTMLElement;
    await user.click(within(row).getByRole("button", { name: "Close sprint" }));
    expect(await screen.findByRole("alertdialog")).toHaveTextContent("no later sprint exists");
  });

  it("blocks archiving a sprint that still has issues", () => {
    const { onArchive } = setup();
    const [full, empty] = screen.getAllByRole("listitem") as HTMLElement[];
    const blocked = within(full as HTMLElement).getByRole("button", { name: "Archive" });
    expect(blocked).toHaveAttribute("aria-disabled", "true");
    expect(blocked).toHaveAttribute("title");
    blocked.click();
    expect(onArchive).not.toHaveBeenCalled();
    expect(within(empty as HTMLElement).getByRole("button", { name: "Archive" })).toBeEnabled();
  });

  it("creates a sprint from the default dates", async () => {
    const user = userEvent.setup();
    const { onCreate } = setup();
    await user.click(screen.getByRole("button", { name: "New sprint" }));
    await user.type(screen.getByRole("textbox", { name: "Name (optional)" }), "  Polish ");
    await user.click(screen.getByRole("button", { name: "Create sprint" }));
    expect(onCreate).toHaveBeenCalledWith({
      name: "Polish",
      startsOn: "2026-12-28",
      endsOn: "2027-01-10",
    });
  });

  it("keeps the form and what was typed when the write is refused, and closes it when accepted", async () => {
    const user = userEvent.setup();
    const onCreate = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    setup({ onCreate });
    await user.click(screen.getByRole("button", { name: "New sprint" }));
    await user.type(screen.getByRole("textbox", { name: "Name (optional)" }), "Polish");
    await user.click(screen.getByRole("button", { name: "Create sprint" }));
    expect(screen.getByRole("textbox", { name: "Name (optional)" })).toHaveValue("Polish");
    await user.click(screen.getByRole("button", { name: "Create sprint" }));
    expect(onCreate).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("textbox", { name: "Name (optional)" })).toBeNull();
  });

  it("shows no write controls to a member who cannot manage sprints", () => {
    setup({ canManage: false });
    expect(screen.getByText("Only team leads and admins manage sprints.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "New sprint" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Close sprint" })).toBeNull();
  });

  it("shows the last refusal", () => {
    setup({ error: "Sprint dates overlap Sprint 1." });
    expect(screen.getByRole("alert")).toHaveTextContent("overlap");
  });
});
