import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expectNoAxeViolations } from "@rumik/web-ui/testing";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryLocalStore } from "@rumik/infra-sync";
import type { LocalRow } from "@rumik/domain/repositories";
import { renderInSync, row, seedWarmTeam } from "../issues/__tests__/replicaFixtures";

const h = vi.hoisted(() => ({
  body: vi.fn<(noteId: string) => unknown>(),
  save: vi.fn<(args: Record<string, unknown>) => unknown>(),
}));
const convexClient = vi.hoisted(() => ({
  connectionState: () => ({ isWebSocketConnected: true, connectionCount: 1 }),
  query: vi.fn(async (_ref: never, args: { noteId: string }) => h.body(args.noteId)),
  mutation: vi.fn(async (_ref: never, args: Record<string, unknown>) => h.save(args)),
}));
vi.mock("convex/react", () => ({ useConvex: () => convexClient }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }));

import { WebNotesScreen } from "./notes-screen";

const paragraph = (text: string) => ({
  type: "paragraph",
  content: [{ type: "text", text }],
});
const doc = (...texts: string[]) => ({ type: "doc", content: texts.map(paragraph) });

beforeAll(() => {
  document.elementFromPoint = () => null;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
});

const NOW = Date.UTC(2026, 11, 16, 9, 0, 0);
const noteRow = (id: string, title: string, excerpt: string, extra: Record<string, unknown> = {}) =>
  row("notes", id, "user:M", {
    title,
    excerpt,
    mode: "quick",
    tags: [],
    createdAt: NOW,
    updatedAt: NOW,
    ...extra,
  });

async function seeded(rows: LocalRow[] = []) {
  const store = new MemoryLocalStore();
  await seedWarmTeam(store, [], "user:M");
  if (rows.length > 0) await store.applyBatch({ upserts: rows, deletes: [] });
  return store;
}

beforeEach(() => {
  vi.clearAllMocks();
  h.body.mockImplementation(() => ({ rev: 1, content: doc("Loaded body") }));
  h.save.mockImplementation(async () => ({ rev: 2 }));
});

describe("WebNotesScreen", () => {
  it("has no axe violations", async () => {
    const store = await seeded([
      noteRow("n1", "First note", "Ship the notes layer", { updatedAt: NOW }),
    ]);
    renderInSync(<WebNotesScreen workspaceId="w1" noteId="n1" onNavigate={vi.fn()} />, store);
    await screen.findByRole("textbox", { name: "Note body" });
    await expectNoAxeViolations(document.body);
  });

  it("lists notes, marks the open one and shows the private badge, title and editor", async () => {
    const store = await seeded([
      noteRow("n1", "First note", "Ship the notes layer", { updatedAt: NOW }),
      noteRow("n2", "Second note", "Another thought", { updatedAt: NOW - 1000 }),
    ]);
    const view = renderInSync(
      <WebNotesScreen workspaceId="w1" noteId="n1" onNavigate={vi.fn()} />,
      store,
    );
    const rowButton = await screen.findByRole("button", { name: /First note/ });
    expect(rowButton).toHaveAttribute("aria-current", "true");
    expect(screen.getByRole("button", { name: /Second note/ })).toBeInTheDocument();
    expect(screen.getByLabelText("Search notes")).toBeInTheDocument();
    expect(screen.getByText("Private · Only you")).toBeInTheDocument();
    expect(screen.getByLabelText("Note title")).toHaveValue("First note");
    const editor = await screen.findByRole("textbox", { name: "Note body" });
    await waitFor(() => expect(editor).toHaveAttribute("contenteditable", "true"));
    expect(editor).toHaveTextContent("Loaded body");
    expect(view.engine.write).not.toHaveBeenCalled();
  });

  it("writes a recording card in the language of the page", async () => {
    document.cookie = "LOCALE=es;path=/";
    try {
      h.body.mockImplementation(() => ({
        rev: 1,
        content: {
          type: "doc",
          content: [
            {
              type: "recordingBlock",
              attrs: {
                recordingId: "rec-1",
                kind: "voice",
                title: "Planificación",
                startedAt: NOW,
                durationMs: 61_000,
                lines: [{ speaker: "me", text: "Hola equipo", offsetMs: 4000 }],
              },
            },
          ],
        },
      }));
      const store = await seeded([noteRow("n1", "First note", "Ship the notes layer")]);
      renderInSync(<WebNotesScreen workspaceId="w1" noteId="n1" onNavigate={vi.fn()} />, store);
      expect(await screen.findByLabelText("Título de la grabación")).toHaveValue("Planificación");
      expect(screen.queryByLabelText("Recording title")).not.toBeInTheDocument();
    } finally {
      document.cookie = "LOCALE=;path=/;max-age=0";
    }
  });

  it("filters the list through note search", async () => {
    const user = userEvent.setup();
    const store = await seeded([
      noteRow("n1", "First note", "Ship the notes layer"),
      noteRow("n2", "Second note", "Grocery list"),
    ]);
    renderInSync(<WebNotesScreen workspaceId="w1" noteId={null} onNavigate={vi.fn()} />, store);
    await screen.findByRole("button", { name: /First note/ });
    await user.type(screen.getByLabelText("Search notes"), "ship");
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /Second note/ })).not.toBeInTheDocument(),
    );
    expect(screen.getByRole("button", { name: /First note/ })).toBeInTheDocument();
  });

  it("never says no notes match while the first query is read", async () => {
    const store = await seeded([noteRow("n1", "First note", "Ship the notes layer")]);
    renderInSync(<WebNotesScreen workspaceId="w1" noteId={null} onNavigate={vi.fn()} />, store);
    await screen.findByRole("button", { name: /First note/ });
    fireEvent.change(screen.getByLabelText("Search notes"), { target: { value: "ship" } });
    expect(screen.queryByText("No notes match your search.")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /First note/ })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Search notes"), { target: { value: "absent" } });
    expect(await screen.findByText("No notes match your search.")).toBeInTheDocument();
  });

  it("drops the no match message as soon as the query changes", async () => {
    const store = await seeded([noteRow("n1", "First note", "Ship the notes layer")]);
    renderInSync(<WebNotesScreen workspaceId="w1" noteId={null} onNavigate={vi.fn()} />, store);
    await screen.findByRole("button", { name: /First note/ });
    fireEvent.change(screen.getByLabelText("Search notes"), { target: { value: "absent" } });
    await screen.findByText("No notes match your search.");
    fireEvent.change(screen.getByLabelText("Search notes"), { target: { value: "ship" } });
    expect(screen.queryByText("No notes match your search.")).not.toBeInTheDocument();
    expect(await screen.findByRole("button", { name: /First note/ })).toBeInTheDocument();
  });

  it("lists every note when the search cannot be read", async () => {
    const store = await seeded([
      noteRow("n1", "First note", "Ship the notes layer"),
      noteRow("n2", "Second note", "Grocery list"),
    ]);
    const search = store.searchNotes.bind(store);
    vi.spyOn(store, "searchNotes").mockImplementation(async (query) => {
      if (query === "broken") throw new Error("read failed");
      return search(query);
    });
    renderInSync(<WebNotesScreen workspaceId="w1" noteId={null} onNavigate={vi.fn()} />, store);
    await screen.findByRole("button", { name: /Second note/ });
    fireEvent.change(screen.getByLabelText("Search notes"), { target: { value: "ship" } });
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /Second note/ })).not.toBeInTheDocument(),
    );
    fireEvent.change(screen.getByLabelText("Search notes"), { target: { value: "broken" } });
    expect(await screen.findByRole("button", { name: /Second note/ })).toBeInTheDocument();
    expect(screen.queryByText("No notes match your search.")).not.toBeInTheDocument();
  });

  it("edits the title on blur and archives the note", async () => {
    const user = userEvent.setup();
    const store = await seeded([noteRow("n1", "First note", "Ship the notes layer")]);
    const onNavigate = vi.fn();
    const view = renderInSync(
      <WebNotesScreen workspaceId="w1" noteId="n1" onNavigate={onNavigate} />,
      store,
    );
    const title = await screen.findByLabelText("Note title");
    await user.clear(title);
    await user.type(title, "Renamed note");
    await user.tab();
    await waitFor(() =>
      expect(view.engine.write).toHaveBeenCalledWith(
        expect.objectContaining({
          fn: "notes:updateNote",
          args: expect.objectContaining({ noteId: "n1", patch: { title: "Renamed note" } }),
        }),
      ),
    );
    await user.click(screen.getByRole("button", { name: "Archive note" }));
    await waitFor(() =>
      expect(view.engine.write).toHaveBeenCalledWith(
        expect.objectContaining({
          fn: "notes:archiveNote",
          args: expect.objectContaining({ noteId: "n1" }),
        }),
      ),
    );
    expect(onNavigate).toHaveBeenCalledWith(null);
  });

  it("creates a note from the New note button", async () => {
    const user = userEvent.setup();
    const store = await seeded();
    const onNavigate = vi.fn();
    const view = renderInSync(
      <WebNotesScreen workspaceId="w1" noteId={null} onNavigate={onNavigate} />,
      store,
    );
    await user.click(await screen.findByRole("button", { name: "New note" }));
    await waitFor(() =>
      expect(view.engine.write).toHaveBeenCalledWith(
        expect.objectContaining({ fn: "notes:createNote" }),
      ),
    );
    await waitFor(() => expect(onNavigate).toHaveBeenCalledWith(expect.any(String)));
  });

  it("warns near the body limit and errors past it", async () => {
    const store = await seeded([noteRow("n1", "Long note", "")]);
    h.body.mockImplementation(() => ({
      rev: 1,
      content: doc("x".repeat(470 * 1024)),
    }));
    const first = renderInSync(
      <WebNotesScreen workspaceId="w1" noteId="n1" onNavigate={vi.fn()} />,
      store,
    );
    expect(await screen.findByText(/close to the size limit/)).toHaveAttribute("role", "status");
    first.unmount();

    h.body.mockImplementation(() => ({
      rev: 1,
      content: doc("x".repeat(540 * 1024)),
    }));
    renderInSync(<WebNotesScreen workspaceId="w1" noteId="n1" onNavigate={vi.fn()} />, store);
    expect(await screen.findByRole("alert")).toHaveTextContent(/too large to sync/);
  });

  it("shows the offline draft reconciliation notice while a draft waits to merge", async () => {
    const store = await seeded([noteRow("n1", "Draft note", "Local draft")]);
    await store.putOfflineNoteDraft({
      noteId: "n1",
      scopeKey: "user:M",
      baseBodyRev: 1,
      baseContent: doc("Base"),
      draftContent: doc("Mine offline"),
      updatedAt: NOW,
    });
    // A save that never resolves keeps the draft waiting in the merge state.
    h.save.mockImplementation(() => new Promise(() => {}));
    renderInSync(<WebNotesScreen workspaceId="w1" noteId="n1" onNavigate={vi.fn()} />, store);
    expect(await screen.findByText("1 offline edit is waiting to merge.")).toHaveAttribute(
      "role",
      "status",
    );
    expect(await screen.findByText(/Merging your offline edits/)).toBeInTheDocument();
    const editor = await screen.findByRole("textbox", { name: "Note body" });
    await waitFor(() => expect(editor).toHaveTextContent("Mine offline"));
    expect(within(editor).getByText("Mine offline")).toBeInTheDocument();
  });
});
