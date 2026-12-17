import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DocPropertiesStrip, type DocPropertiesStripProps } from "./doc-properties-strip";
import {
  buildDocScopeOptions,
  docScopeConfirmation,
  docScopeMove,
  type DocScopeOption,
} from "./doc-scope";
import { docStatusColor } from "./doc-status-chip";

afterEach(cleanup);

const ME = "m1";
const TEAMS = [
  { id: "t1", key: "DEV", name: "Dev" },
  { id: "t2", key: "DSG", name: "Design" },
];

describe("docScopeMove", () => {
  it("picks the mutation for each transition", () => {
    expect(docScopeMove("ws", "team:t1")).toBe("move");
    expect(docScopeMove("team:t1", "ws")).toBe("move");
    expect(docScopeMove("team:t1", "team:t2")).toBe("move");
    expect(docScopeMove("user:m1", "ws")).toBe("publish");
    expect(docScopeMove("user:m1", "team:t1")).toBe("publish");
    expect(docScopeMove("ws", "user:m1")).toBe("private");
    expect(docScopeMove("team:t1", "user:m1")).toBe("private");
  });

  it("does nothing for the same scope or a move between drafts", () => {
    expect(docScopeMove("ws", "ws")).toBe("none");
    expect(docScopeMove("user:m1", "user:m1")).toBe("none");
    expect(docScopeMove("user:m1", "user:m2")).toBe("none");
  });

  it("asks only where the readers of the doc change", () => {
    expect(docScopeConfirmation("move", "Dev")).toBeNull();
    expect(docScopeConfirmation("none", "Dev")).toBeNull();
    expect(docScopeConfirmation("publish", "Dev")).toMatchObject({
      title: "Publish to Dev?",
      action: "Publish",
    });
    expect(docScopeConfirmation("private", "Private")).toMatchObject({
      title: "Make this doc private?",
      action: "Make private",
    });
  });
});

describe("buildDocScopeOptions", () => {
  it("lists the workspace, every team and Private, in that order", () => {
    const options = buildDocScopeOptions({ memberId: ME, teams: TEAMS, canMakePrivate: true });
    expect(options.map((option) => option.scopeKey)).toEqual([
      "ws",
      "team:t1",
      "team:t2",
      "user:m1",
    ]);
    expect(options.map((option) => option.label)).toEqual([
      "Workspace",
      "Dev",
      "Design",
      "Private",
    ]);
    expect(options.every((option) => option.disabled !== true)).toBe(true);
  });

  it("disables Private for a viewer who does not own the doc", () => {
    const options = buildDocScopeOptions({ memberId: ME, teams: TEAMS, canMakePrivate: false });
    expect(options.at(-1)).toMatchObject({ kind: "private", disabled: true });
  });
});

describe("DocPropertiesStrip scope chip", () => {
  const options: DocScopeOption[] = buildDocScopeOptions({
    memberId: ME,
    teams: TEAMS,
    canMakePrivate: true,
  });
  const strip = (overrides: Partial<DocPropertiesStripProps> = {}) => {
    const props: DocPropertiesStripProps = {
      status: "published",
      onStatusChange: vi.fn(),
      ownerName: "Ana Ruiz",
      linkedTicket: null,
      scopeKey: "team:t1",
      scopeLabel: "Dev",
      scopeOptions: options,
      onScopeChange: vi.fn(),
      tags: [],
      onTagsChange: vi.fn(),
      ...overrides,
    };
    render(<DocPropertiesStrip {...props} />);
    return props;
  };
  const openScope = async (user: ReturnType<typeof userEvent.setup>, label: string) =>
    user.click(screen.getByRole("button", { name: `Scope: ${label}` }));

  it("lists the workspace, the member's teams and Private", async () => {
    strip();
    const user = userEvent.setup();
    await openScope(user, "Dev");
    const items = await screen.findAllByRole("menuitemradio");
    expect(items.map((item) => item.textContent)).toEqual([
      expect.stringContaining("Workspace"),
      expect.stringContaining("Dev"),
      expect.stringContaining("Design"),
      expect.stringContaining("Private"),
    ]);
    expect(screen.getByRole("menuitemradio", { name: /Dev/ })).toHaveAttribute(
      "aria-checked",
      "true",
    );
  });

  it("moves between the workspace and a team at once, with no question", async () => {
    const props = strip();
    const user = userEvent.setup();
    await openScope(user, "Dev");
    await user.click(await screen.findByRole("menuitemradio", { name: /Workspace/ }));
    expect(props.onScopeChange).toHaveBeenCalledWith("ws");
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("asks before hiding a published doc, and moves only on confirm", async () => {
    const props = strip();
    const user = userEvent.setup();
    await openScope(user, "Dev");
    await user.click(await screen.findByRole("menuitemradio", { name: /Private/ }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText("Make this doc private?")).toBeInTheDocument();
    expect(props.onScopeChange).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "Make private" }));
    expect(props.onScopeChange).toHaveBeenCalledTimes(1);
    expect(props.onScopeChange).toHaveBeenCalledWith("user:m1");
  });

  it("asks before publishing a private doc, and a cancel moves nothing", async () => {
    const props = strip({ scopeKey: "user:m1", scopeLabel: "Private", status: "draft" });
    const user = userEvent.setup();
    await openScope(user, "Private");
    await user.click(await screen.findByRole("menuitemradio", { name: /Design/ }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText("Publish to Design?")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(props.onScopeChange).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();

    await openScope(user, "Private");
    await user.click(await screen.findByRole("menuitemradio", { name: /Workspace/ }));
    await user.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Publish" }),
    );
    expect(props.onScopeChange).toHaveBeenCalledTimes(1);
    expect(props.onScopeChange).toHaveBeenCalledWith("ws");
  });

  it("does not offer Private to someone who is not the owner", async () => {
    const props = strip({
      scopeOptions: buildDocScopeOptions({ memberId: ME, teams: TEAMS, canMakePrivate: false }),
    });
    const user = userEvent.setup();
    await openScope(user, "Dev");
    await user.click(await screen.findByRole("menuitemradio", { name: /Private/ }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(props.onScopeChange).not.toHaveBeenCalled();
  });

  it("is a plain chip for a viewer or when the app passes no handler", () => {
    strip({ readOnly: true });
    expect(screen.queryByRole("button", { name: /^Scope:/ })).not.toBeInTheDocument();
    expect(screen.getByLabelText("Scope: Dev")).toBeInTheDocument();
    cleanup();
    strip({ onScopeChange: undefined });
    expect(screen.queryByRole("button", { name: /^Scope:/ })).not.toBeInTheDocument();
  });
});

describe("DocPropertiesStrip layout pieces", () => {
  const strip = (overrides: Partial<DocPropertiesStripProps> = {}) => {
    const props: DocPropertiesStripProps = {
      status: "in_review",
      onStatusChange: vi.fn(),
      ownerName: "Ana Ruiz",
      linkedTicket: null,
      scopeLabel: "Workspace",
      tags: ["hr", "launch"],
      onTagsChange: vi.fn(),
      ...overrides,
    };
    render(<DocPropertiesStrip {...props} />);
    return props;
  };

  it("draws the status with a coloured dot that follows the status", () => {
    strip({ status: "published" });
    const dot = screen.getByTestId("doc-status-dot");
    expect(dot).toHaveStyle({ backgroundColor: docStatusColor("published") });
    expect(docStatusColor("published")).not.toBe(docStatusColor("draft"));
    expect(screen.getByRole("button", { name: "Status: Published" })).toBeInTheDocument();
  });

  it("draws the owner as an avatar and a name", () => {
    strip();
    const owner = screen.getByLabelText("Owner: Ana Ruiz");
    expect(within(owner).getByText("AR")).toBeInTheDocument();
    expect(owner).toHaveTextContent("Ana Ruiz");
  });

  it("shows None without a ticket, and a badge that opens the issue with one", async () => {
    strip();
    expect(screen.getByText("None")).toBeInTheDocument();
    cleanup();
    const onOpenLinkedTicket = vi.fn();
    strip({ linkedTicket: { key: "RMK-14", title: "Handoff" }, onOpenLinkedTicket });
    expect(screen.queryByText("None")).not.toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: "Open RMK-14: Handoff" }));
    expect(onOpenLinkedTicket).toHaveBeenCalledTimes(1);
  });

  it("keeps the tag chips and the + button in one inline group, never a full-width line", () => {
    strip();
    const group = screen.getByTestId("doc-tags");
    expect(within(group).getByText("hr")).toBeInTheDocument();
    expect(within(group).getByText("launch")).toBeInTheDocument();
    // The "+" is inside the same group, after the chips.
    const add = within(group).getByRole("button", { name: "Add tag" });
    expect(group.lastElementChild).toBe(add);
    // An inline group inside the row's field, so it wraps with the row and never takes a line.
    expect(group.tagName).toBe("SPAN");
    expect(group.parentElement?.tagName).toBe("DIV");
    expect(screen.getByRole("group", { name: "Properties" }).children).toHaveLength(5);
  });

  it("opens an input from the + and closes it on Escape without saving", async () => {
    const props = strip();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Add tag" }));
    await user.type(screen.getByLabelText("New tag"), "draft{Escape}");
    expect(screen.queryByLabelText("New tag")).not.toBeInTheDocument();
    expect(props.onTagsChange).not.toHaveBeenCalled();
  });
});
