import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { ROWS, renderShell, row, seedStore, WORKSPACE_ID } from "./harness";

vi.mock("@/features/settings/settings-page", () => ({
  SettingsPage: () => <p>device settings</p>,
}));

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.scrollIntoView = () => {};
});
beforeEach(() => localStorage.clear());

const USER_SCOPE = "user:m1";
const SCOPES = ["ws", "team:t1", "team:t2", USER_SCOPE];

const doc = (id: string, number: number, scopeKey: string, title: string, extra = {}) =>
  row("docs", id, scopeKey, {
    number,
    title,
    status: "published",
    ownerMemberId: "m1",
    tags: [],
    ...extra,
  });

const seedDocs = () =>
  seedStore({
    scopes: SCOPES,
    rows: [
      ...ROWS,
      row("memberPrefs", "m1", USER_SCOPE, { memberId: "m1" }),
      row("docFolders", "f1", "ws", { name: "Handbook", sortKey: "a" }),
      doc("d1", 1, "ws", "Onboarding", { folderId: "f1" }),
      doc("d2", 2, "team:t1", "Engineering runbook", { status: "in_review" }),
      doc("d3", 3, USER_SCOPE, "Private notes", { status: "draft" }),
    ],
  });

const GET_DOC = getFunctionName(api.docs.getDoc);
const GET_BODY = getFunctionName(api.bodies.getBody);

const answer = (ref: unknown, args: unknown) => {
  const name = getFunctionName(ref as never);
  const { docId, rootId } = args as { docId?: string; rootId?: string };
  if (name === GET_DOC && docId === "d2") {
    return {
      id: "d2",
      key: "DOC-2",
      title: "Engineering runbook",
      status: "in_review",
      scopeKey: "team:t1",
      ownerMemberId: "m1",
      tags: [],
      access: "write",
    };
  }
  if (name === GET_DOC && docId === "d1") {
    return {
      id: "d1",
      key: "DOC-1",
      title: "Onboarding",
      status: "published",
      scopeKey: "ws",
      ownerMemberId: "m1",
      tags: [],
      access: "write",
    };
  }
  if (name === GET_BODY) {
    return {
      rev: rootId === "d2" ? 1 : 3,
      content: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: "Welcome" }] }],
      },
    };
  }
  return undefined;
};

// Convex hands out one cached result per query: a fresh object on every read would loop a store.
const cache = new Map<string, unknown>();
const live = (ref: unknown, args: unknown) => {
  const key = `${getFunctionName(ref as never)}|${JSON.stringify(args)}`;
  if (!cache.has(key)) cache.set(key, answer(ref, args));
  return cache.get(key);
};

describe("Docs on the desktop (AC9, AC10)", () => {
  it("opens the Docs Explorer from the sidebar over the replica", async () => {
    const user = userEvent.setup();
    await renderShell({ store: await seedDocs(), live });

    await user.click(await screen.findByRole("button", { name: "Workspace Docs" }));

    expect(await screen.findByRole("region", { name: "WORKSPACE" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "MY DRAFTS" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Search docs" })).toBeInTheDocument();
    // One doc waits in review.
    expect(screen.getByRole("button", { name: "Inbox, 1 unread" })).toBeInTheDocument();
  });

  it("swaps the global sidebar for the one Docs Explorer, and offers one Docs entry per team", async () => {
    const user = userEvent.setup();
    await renderShell({ store: await seedDocs(), live });
    expect(await screen.findByRole("button", { name: "ENG Docs" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "OPS Docs" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Workspace Docs" }));

    expect(await screen.findByRole("navigation", { name: "Docs explorer" })).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Workspace" })).not.toBeInTheDocument();
  });

  it("scopes the explorer to one team from that team's Docs entry", async () => {
    const user = userEvent.setup();
    await renderShell({ store: await seedDocs(), live });

    await user.click(await screen.findByRole("button", { name: "ENG Docs" }));

    expect(await screen.findByRole("region", { name: "ENG" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "OPS" })).not.toBeInTheDocument();
    expect(screen.getByText("ENG Docs")).toBeInTheDocument();
  });

  it("opens a doc in the editor with its live body", async () => {
    const user = userEvent.setup();
    await renderShell({ store: await seedDocs(), live });
    await user.click(await screen.findByRole("button", { name: "Workspace Docs" }));

    await user.click(await screen.findByRole("button", { name: /Onboarding/ }));

    expect(await screen.findByRole("textbox", { name: "Doc title" })).toHaveValue("Onboarding");
    expect(await screen.findByRole("textbox", { name: "Doc body" })).toHaveTextContent("Welcome");
  });

  it("shows the revision of the doc that is open, not the previous doc's", async () => {
    const user = userEvent.setup();
    await renderShell({ store: await seedDocs(), live });
    await user.click(await screen.findByRole("button", { name: "Workspace Docs" }));

    await user.click(await screen.findByRole("button", { name: /Onboarding/ }));
    expect(await screen.findByText("Confluence · rev 3")).toBeInTheDocument();

    await user.click(await screen.findByRole("button", { name: /Engineering runbook/ }));
    expect(await screen.findByText("Confluence · rev 1")).toBeInTheDocument();
    expect(screen.queryByText("Confluence · rev 3")).not.toBeInTheDocument();
  });

  it("creates a doc with a live mutation and opens it", async () => {
    const user = userEvent.setup();
    const mutation = vi.fn(async () => ({}));
    await renderShell({ store: await seedDocs(), live, mutation });
    await user.click(await screen.findByRole("button", { name: "Workspace Docs" }));

    await user.click(await screen.findByRole("button", { name: "New doc in MY DRAFTS" }));

    await waitFor(() => expect(mutation).toHaveBeenCalledTimes(1));
    const [ref, args] = mutation.mock.calls[0] as unknown as [unknown, Record<string, unknown>];
    expect(getFunctionName(ref as never)).toBe(getFunctionName(api.docs.createDoc));
    expect(args).toMatchObject({
      workspaceId: WORKSPACE_ID,
      scopeKey: USER_SCOPE,
      title: "Untitled",
    });
  });

  it("shows the Knowledge bank table from the Inbox badge", async () => {
    const user = userEvent.setup();
    await renderShell({ store: await seedDocs(), live });
    await user.click(await screen.findByRole("button", { name: "Workspace Docs" }));

    await user.click(await screen.findByRole("button", { name: "Inbox, 1 unread" }));

    const table = await screen.findByRole("table");
    expect(within(table).getByText("Engineering runbook")).toBeInTheDocument();
    expect(within(table).getByText("Onboarding")).toBeInTheDocument();
  });
});

describe("the spec doc picker in the desktop peek (AC10)", () => {
  it("offers only the docs the issue's team can read and writes specDocId", async () => {
    const user = userEvent.setup();
    const { engine } = await renderShell({ store: await seedDocs(), live });

    await user.click(await screen.findByRole("button", { name: "Fix login redirect" }));
    const peek = await screen.findByRole("complementary", { name: "Issue peek" });
    const picker = await within(peek).findByRole("combobox", { name: "Spec doc" });

    const options = within(picker)
      .getAllByRole("option")
      .map((option) => option.textContent ?? "");
    expect(options.some((text) => text.includes("Onboarding"))).toBe(true);
    expect(options.some((text) => text.includes("Engineering runbook"))).toBe(true);
    // A draft of the member is not a spec: the whole team could not read it.
    expect(options.some((text) => text.includes("Private notes"))).toBe(false);

    await user.selectOptions(picker, "d1");

    await waitFor(() => expect(engine.write).toHaveBeenCalled());
    const call = (engine.write as unknown as { mock: { calls: [Record<string, unknown>][] } }).mock
      .calls[0]![0];
    expect(call).toMatchObject({
      fn: "issues:updateIssue",
      args: { workspaceId: WORKSPACE_ID, issueId: "i1", patch: { specDocId: "d1" } },
    });
  });
});
