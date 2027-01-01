import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ROWS, WORKSPACE_ID, headerNewIssueButton, renderShell, row, seedStore } from "./harness";

const originalCreateObjectURL = Object.getOwnPropertyDescriptor(URL, "createObjectURL");
const originalRevokeObjectURL = Object.getOwnPropertyDescriptor(URL, "revokeObjectURL");

function restoreUrlProperty(
  name: "createObjectURL" | "revokeObjectURL",
  descriptor: PropertyDescriptor | undefined,
) {
  if (descriptor === undefined) delete (URL as unknown as Record<string, unknown>)[name];
  else Object.defineProperty(URL, name, descriptor);
}

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.scrollIntoView = () => {};
  // ProseMirror resolves a click's position with these; jsdom has no layout.
  document.elementFromPoint = () => null;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
});
beforeEach(() => {
  localStorage.clear();
  URL.createObjectURL = vi.fn(() => "blob:local-preview");
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => {
  vi.unstubAllGlobals();
  restoreUrlProperty("createObjectURL", originalCreateObjectURL);
  restoreUrlProperty("revokeObjectURL", originalRevokeObjectURL);
});

const doc = (text: string) => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});

const PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);

type WriteCall = {
  fn: string;
  args: Record<string, unknown>;
};

const writes = (engine: unknown): WriteCall[] =>
  (engine as { write: { mock: { calls: [WriteCall][] } } }).write.mock.calls.map(([call]) => call);

const USER_SCOPE = "user:m1";

describe("the team issues screen overlays (desktop characterization)", () => {
  it("opens a peek, edits through it, closes it and returns focus to the row", async () => {
    const user = userEvent.setup();
    const { engine } = await renderShell();
    await user.click(await screen.findByRole("button", { name: "Fix login redirect" }));
    const peek = await screen.findByRole("complementary", { name: "Issue peek" });

    await user.click(within(peek).getByRole("combobox", { name: /^Priority:/ }));
    await user.click(await screen.findByRole("option", { name: "Urgent" }));
    await waitFor(() => expect(writes(engine)).toHaveLength(1));
    expect(writes(engine)[0]).toMatchObject({
      fn: "issues:updateIssue",
      args: { workspaceId: WORKSPACE_ID, issueId: "i1", patch: { priority: 1 } },
    });

    const close = within(peek).getByRole("button", { name: "Close peek" });
    close.focus();
    await user.keyboard("{Escape}");

    await waitFor(() =>
      expect(screen.queryByRole("complementary", { name: "Issue peek" })).not.toBeInTheDocument(),
    );
    expect(screen.getByRole("button", { name: "Fix login redirect" })).toHaveFocus();
  });

  it("saves an unsaved description on Esc and keeps the peek open until the next Esc", async () => {
    const user = userEvent.setup();
    const mutation = vi.fn(async () => ({ rev: 4 }));
    await renderShell({ body: { rev: 3, content: doc("Steps") }, mutation });
    await user.click(await screen.findByRole("button", { name: "Fix login redirect" }));
    const peek = await screen.findByRole("complementary", { name: "Issue peek" });
    const editor = await within(peek).findByRole("textbox", { name: "Description" });
    await waitFor(() => expect(editor).toHaveAttribute("contenteditable", "true"));

    await user.click(editor);
    await user.keyboard("More ");
    await user.keyboard("{Escape}");

    await waitFor(() => expect(mutation).toHaveBeenCalledTimes(1));
    const [ref, args] = mutation.mock.calls[0] as unknown as [never, Record<string, unknown>];
    expect(getFunctionName(ref)).toBe("bodies:saveBody");
    expect(JSON.stringify(args.content)).toContain("More Steps");
    expect(screen.getByRole("complementary", { name: "Issue peek" })).toBeInTheDocument();

    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("complementary", { name: "Issue peek" })).not.toBeInTheDocument(),
    );
  });

  it("creates an issue from the team screen form", async () => {
    const user = userEvent.setup();
    const { engine } = await renderShell();
    await screen.findByRole("button", { name: "Fix login redirect" });
    await user.click(headerNewIssueButton());
    const dialog = await screen.findByRole("dialog", { name: /New issue/ });

    await user.type(within(dialog).getByLabelText("Title"), "Characterized create");
    await user.click(within(dialog).getByRole("button", { name: "Create issue" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(writes(engine)).toHaveLength(1);
    expect(writes(engine)[0]).toMatchObject({
      fn: "issues:createIssue",
      args: { workspaceId: WORKSPACE_ID, teamId: "t1", title: "Characterized create" },
    });
  });

  it("stages a peek title edit in the private draft while Draft mode is on", async () => {
    const user = userEvent.setup();
    const store = await seedStore({
      scopes: ["ws", "team:t1", "team:t2", USER_SCOPE],
      rows: [
        ...ROWS,
        row("changesets", "c1", USER_SCOPE, {
          status: "open",
          name: "Draft",
          ownerMemberId: "m1",
          opCount: 0,
          updatedAt: 10,
        }),
      ],
    });
    const { engine } = await renderShell({ store });
    await screen.findByRole("button", { name: "Fix login redirect" });
    await user.click(await screen.findByRole("switch", { name: "My drafts" }));

    await user.click(await screen.findByRole("button", { name: "Fix login redirect" }));
    const peek = await screen.findByRole("complementary", { name: "Issue peek" });
    const title = within(peek).getByRole("textbox", { name: "Title" });
    await user.clear(title);
    await user.type(title, "Drafted fix{Enter}");

    await waitFor(() => expect(writes(engine)).toHaveLength(1));
    expect(writes(engine)[0]).toMatchObject({
      fn: "changesets:appendChangesetOp",
      args: {
        workspaceId: WORKSPACE_ID,
        changesetId: "c1",
        op: { opType: "update", targetId: "i1", patch: { title: "Drafted fix" } },
      },
    });
  });

  it("uploads an image attached in the new issue form for the team and the minted issue", async () => {
    const user = userEvent.setup();
    const mutation = vi.fn(async (ref: unknown) => {
      if (getFunctionName(ref as never) === "attachments:generateUploadUrl") {
        return { uploadUrl: "https://up.test/u", attachmentId: "att-1" };
      }
      return {};
    });
    const action = vi.fn(async () => ({
      attachmentId: "att-1",
      contentType: "image/png",
      size: PNG_BYTES.byteLength,
    }));
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ storageId: "s1" }), { status: 200 })),
    );
    // The upload uses XHR for progress when it exists; jsdom's would reach the network.
    vi.stubGlobal("XMLHttpRequest", undefined);
    try {
      await renderShell({ mutation, action });
      await screen.findByRole("button", { name: "Fix login redirect" });
      await user.click(headerNewIssueButton());
      await screen.findByRole("dialog", { name: /New issue/ });

      const input = screen.getByTestId("attach-file-input");
      await act(async () => {
        fireEvent.change(input, {
          target: { files: [new File([PNG_BYTES], "shot.png", { type: "image/png" })] },
        });
      });

      await waitFor(() => expect(action).toHaveBeenCalledTimes(1));
      const generate = mutation.mock.calls.find(
        ([ref]) => getFunctionName(ref as never) === "attachments:generateUploadUrl",
      );
      expect(generate).toBeDefined();
      const [, generateArgs] = generate as unknown as [unknown, Record<string, unknown>];
      const [finalizeRef, finalizeArgs] = action.mock.calls[0] as unknown as [
        unknown,
        Record<string, unknown>,
      ];
      expect(getFunctionName(finalizeRef as never)).toBe("attachments:finalize");
      expect(generateArgs).toMatchObject({
        workspaceId: WORKSPACE_ID,
        teamId: "t1",
        rootKind: "issue",
        contentType: "image/png",
        fileName: "shot.png",
      });
      expect(finalizeArgs).toMatchObject({
        workspaceId: WORKSPACE_ID,
        teamId: "t1",
        rootKind: "issue",
        rootId: generateArgs.rootId,
        attachmentId: "att-1",
        storageId: "s1",
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("ignores layout shortcuts while focus is in a dialog or menu", async () => {
    const user = userEvent.setup();
    await renderShell();
    await screen.findByRole("button", { name: "Fix login redirect" });
    await user.click(headerNewIssueButton());
    const dialog = await screen.findByRole("dialog", { name: /New issue/ });
    within(dialog).getByRole("button", { name: "Create issue" }).focus();
    await user.keyboard("b");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.queryByRole("button", { name: /Add issue to/ })).not.toBeInTheDocument();
  });

  it("keeps assign-to-self when the member id arrives after the form opens", async () => {
    const user = userEvent.setup();
    const { store, refresh } = await renderShell({
      store: await seedStore({ scopes: ["ws", "team:t1", "team:t2"], rows: ROWS }),
    });
    await screen.findByRole("button", { name: "Fix login redirect" });
    await user.click(headerNewIssueButton());
    const dialog = await screen.findByRole("dialog", { name: /New issue/ });
    expect(within(dialog).getByRole("combobox", { name: "Assignee: No assignee" })).toBeVisible();
    await store.setAccessState({
      accessVersion: 2,
      scopes: ["ws", "team:t1", "team:t2", USER_SCOPE],
    });
    await refresh();
    await waitFor(() =>
      expect(
        within(dialog).getByRole("combobox", { name: "Assignee: Ada Lovelace" }),
      ).toBeVisible(),
    );
  });
});
