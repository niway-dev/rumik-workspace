import { act, fireEvent, screen } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ROWS, renderShell, row, seedStore } from "./harness";

/** Renders of `IssueRow` or `IssueCard` per issue: each issue here has its own `createdAt`. */
const renders = vi.hoisted(() => new Map<number, number>());

vi.mock("../../../../../../packages/web-ui/src/components/ui/motion", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useEnterOnMount: (createdAt?: number) => {
    if (createdAt !== undefined) renders.set(createdAt, (renders.get(createdAt) ?? 0) + 1);
    return false;
  },
}));

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.scrollIntoView = () => {};
});
beforeEach(() => localStorage.clear());

const numbered = ROWS.map((entry) =>
  entry.table === "issues"
    ? { ...entry, data: { ...entry.data, createdAt: Number(entry.id.slice(1)) } }
    : entry,
);
const lease = (issueId: string, agentName: string) =>
  row("issueLeases", `lease-${issueId}`, "team:t1", {
    issueId,
    holder: { agentName, onBehalfOfMemberId: "m1", expiresAt: Date.now() + 10 * 60_000 },
  });
const writeDocs = (title: string) => {
  const found = numbered.find((entry) => entry.id === "i2")!;
  return { ...found, data: { ...found.data, title } };
};

describe.each(["list", "board"] as const)("re-renders on the desktop %s", (layout) => {
  it("renders again only the issue that changed, and only the row of a changed lease", async () => {
    const store = await seedStore({
      rows: [...numbered, lease("i1", "Claude Code"), lease("i4", "Codex")],
    });
    const { refresh } = await renderShell({
      store,
      landing: {
        location: { kind: "team-issues", teamId: "t1", layout, peekIssueId: null },
      },
    });
    expect(await screen.findByText("Claude Code")).toBeInTheDocument();
    expect(screen.getByText("Codex")).toBeInTheDocument();
    await refresh();

    const change = async (upsert: (typeof numbered)[number]) => {
      renders.clear();
      await store.applyBatch({ upserts: [upsert], deletes: [] });
      await refresh();
    };

    await change(writeDocs("Write the docs again"));
    expect(await screen.findByText("Write the docs again")).toBeInTheDocument();
    expect([...renders.keys()]).toEqual([2]);

    await change(lease("i4", "Antigravity"));
    expect(await screen.findByText("Antigravity")).toBeInTheDocument();
    expect([...renders.keys()]).toEqual([4]);
  });

  it("renders again only the issue whose selection changed", async () => {
    const store = await seedStore({ rows: numbered });
    const { refresh } = await renderShell({
      store,
      landing: {
        location: { kind: "team-issues", teamId: "t1", layout, peekIssueId: null },
      },
    });
    const docs = await screen.findByText("Write the docs");
    await refresh();

    const toggle = async () => {
      renders.clear();
      await act(async () => {
        if (layout === "list") {
          fireEvent.click(screen.getByRole("checkbox", { name: "Select RUM-8" }));
        } else {
          fireEvent.click(docs, { ctrlKey: true });
        }
      });
    };

    await toggle();
    expect(screen.getByRole("toolbar", { name: "Selected issues" })).toBeInTheDocument();
    expect([...renders.keys()]).toEqual([2]);

    await toggle();
    expect(screen.queryByRole("toolbar", { name: "Selected issues" })).not.toBeInTheDocument();
    expect([...renders.keys()]).toEqual([2]);
  });
});
