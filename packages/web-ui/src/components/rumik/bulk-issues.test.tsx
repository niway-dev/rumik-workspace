import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { IssueSelection } from "../../lib/selection/use-issue-selection";
import { expectOverlayContract } from "../../testing/overlay-contract";
import { useBulkIssues, type BulkItem, type BulkWrites } from "./bulk-issues";

const { toastSuccess, toastError } = vi.hoisted(() => ({
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));
vi.mock("sonner", () => ({ toast: { success: toastSuccess, error: toastError } }));

const item = (number: number, extra: Partial<BulkItem> = {}): BulkItem => ({
  id: `i${number}`,
  issueKey: `RMK-${number}`,
  statusId: "s1",
  priority: 0,
  assigneeMemberId: null,
  labelIds: [],
  ...extra,
});

const done = (queued: readonly string[]) => ({ queued: [...queued], skipped: [], failed: [] });

function fakeWrites() {
  return {
    updateIssues: vi.fn<BulkWrites["updateIssues"]>(async (ids) => done(ids)),
    archiveIssues: vi.fn<BulkWrites["archiveIssues"]>(async (ids) => done(ids)),
    deleteIssues: vi.fn<BulkWrites["deleteIssues"]>(async (ids) => done(ids)),
    restoreIssues: vi.fn<BulkWrites["restoreIssues"]>(async (ids) => done(ids)),
  };
}

const onRemoved = vi.fn();

function Harness({ items, writes }: { items: BulkItem[]; writes: BulkWrites }) {
  const selection: IssueSelection = {
    ids: new Set(items.map((row) => row.id)),
    blockedReason: null,
    check: () => {},
    selectAll: () => {},
    clear: () => {},
    setOrder: () => {},
  };
  const bulk = useBulkIssues({
    selection,
    items,
    writes,
    statuses: [{ id: "s1", name: "Todo", category: "unstarted" as const }],
    members: [{ id: "m1", name: "Ada" }],
    labels: [
      { id: "l1", name: "bug", color: "#e5484d" },
      { id: "l2", name: "perf", color: "#3e63dd" },
    ],
    failureText: (failure) => failure.reason,
    onRemoved,
  });
  return <>{bulk.bar}</>;
}

const labelled = [item(1, { labelIds: ["l1"] }), item(2, { assigneeMemberId: "m1" })];

async function openLabels() {
  await userEvent.setup().click(screen.getByRole("button", { name: "Labels: Mixed" }));
  return screen.findByRole("menuitemcheckbox", { name: "bug" });
}

beforeEach(() => {
  toastSuccess.mockClear();
  toastError.mockClear();
  onRemoved.mockClear();
});

describe("useBulkIssues", () => {
  it("says Mixed for each property the selection does not share", () => {
    render(<Harness items={labelled} writes={fakeWrites()} />);

    expect(screen.getByRole("button", { name: "Status: Todo" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Priority: No priority" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Assignee: Mixed" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Labels: Mixed" })).toBeInTheDocument();
  });

  it("shows labels as checks with a mixed dash, and sends only the toggled label", async () => {
    const writes = fakeWrites();
    render(<Harness items={labelled} writes={writes} />);

    const bug = await openLabels();
    expect(bug).toHaveAttribute("aria-checked", "mixed");
    expect(bug.querySelector("svg.lucide-minus")).not.toBeNull();
    const perf = screen.getByRole("menuitemcheckbox", { name: "perf" });
    expect(perf).toHaveAttribute("aria-checked", "false");

    fireEvent.click(perf);
    await waitFor(() =>
      expect(writes.updateIssues).toHaveBeenCalledWith(["i1", "i2"], { addLabelIds: ["l2"] }),
    );
    expect(screen.getByRole("menuitemcheckbox", { name: "perf" })).toHaveAttribute(
      "aria-checked",
      "true",
    );

    fireEvent.click(bug);
    await waitFor(() =>
      expect(writes.updateIssues).toHaveBeenCalledWith(["i1", "i2"], { addLabelIds: ["l1"] }),
    );
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "bug" }));
    await waitFor(() =>
      expect(writes.updateIssues).toHaveBeenCalledWith(["i1", "i2"], { removeLabelIds: ["l1"] }),
    );
  });

  it("offers the peek's Assignee choices, with Unassigned and the active people", async () => {
    render(<Harness items={labelled} writes={fakeWrites()} />);

    fireEvent.click(screen.getByRole("button", { name: "Assignee: Mixed" }));
    const unassigned = await screen.findByRole("menuitemradio", { name: "Unassigned" });
    expect(unassigned).toHaveAttribute("aria-checked", "false");
    expect(screen.getByRole("menuitemradio", { name: "Ada" })).toBeInTheDocument();
  });

  it("marks a shared choice and picking the current one saves nothing", async () => {
    const writes = fakeWrites();
    render(<Harness items={[item(1), item(2)]} writes={writes} />);

    fireEvent.click(screen.getByRole("button", { name: "Priority: No priority" }));
    const current = await screen.findByRole("menuitemradio", { name: "No priority" });
    expect(current).toHaveAttribute("aria-checked", "true");
    fireEvent.click(current);
    await waitFor(() => expect(writes.updateIssues).not.toHaveBeenCalled());
  });

  it("names the issues a write skipped or refused, and keeps Undo for the rest", async () => {
    const writes = fakeWrites();
    writes.deleteIssues.mockResolvedValue({
      queued: ["i1"],
      skipped: ["i2"],
      failed: [{ id: "i3", reason: "no workspace" }],
    });
    render(<Harness items={[item(1), item(2), item(3)]} writes={writes} />);

    fireEvent.click(screen.getByRole("button", { name: "Delete" }));

    await waitFor(() => expect(toastSuccess).toHaveBeenCalledTimes(1));
    expect(toastError).toHaveBeenCalledWith("Not changed: RMK-3. no workspace");
    expect(toastError).toHaveBeenCalledWith("Skipped, already archived, deleted or gone: RMK-2");
    expect(onRemoved).toHaveBeenCalledWith(["i1"]);
    toastSuccess.mock.calls[0]![1].action.onClick();
    await waitFor(() => expect(writes.restoreIssues).toHaveBeenCalledWith(["i1"]));
  });

  it("ignores a second Delete or Archive while the first is still being queued", async () => {
    const writes = fakeWrites();
    let finish = () => {};
    writes.deleteIssues.mockImplementationOnce(
      (ids) =>
        new Promise((resolve) => {
          finish = () => resolve(done(ids));
        }),
    );
    render(<Harness items={[item(1), item(2)]} writes={writes} />);

    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    fireEvent.click(screen.getByRole("button", { name: "Archive" }));
    finish();

    await waitFor(() => expect(toastSuccess).toHaveBeenCalledTimes(1));
    expect(writes.deleteIssues).toHaveBeenCalledTimes(1);
    expect(writes.archiveIssues).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(writes.deleteIssues).toHaveBeenCalledTimes(2));
  });

  it("asks before it archives more than 10 issues", async () => {
    const writes = fakeWrites();
    render(<Harness items={Array.from({ length: 11 }, (_, i) => item(i + 1))} writes={writes} />);

    fireEvent.click(screen.getByRole("button", { name: "Archive" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Archive 11 issues?");
    expect(writes.archiveIssues).not.toHaveBeenCalled();
    fireEvent.click(screen.getAllByRole("button", { name: "Archive" }).at(-1)!);

    await waitFor(() => expect(writes.archiveIssues).toHaveBeenCalledTimes(1));
  });

  it("holds the keyboard in its confirmation and gives it back on Escape", async () => {
    render(
      <Harness items={Array.from({ length: 11 }, (_, i) => item(i + 1))} writes={fakeWrites()} />,
    );

    await expectOverlayContract({
      source: "packages/web-ui/src/components/rumik/bulk-issues.tsx",
      trigger: () => screen.getByRole("button", { name: "Delete" }),
      overlay: () => screen.queryByRole("alertdialog"),
      modal: true,
    });
  });
});
