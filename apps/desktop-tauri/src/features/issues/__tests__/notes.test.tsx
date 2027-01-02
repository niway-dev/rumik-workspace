import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expectNoAxeViolations, expectOverlayContract } from "@rumik/web-ui/testing";
import { getFunctionName } from "convex/server";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { commands, type DictationSettings } from "@/bindings";
import { noteActionBus, type OpenNoteRequest } from "@/features/notes/note-action-bus";
import { ROWS, chooseNew, renderShell, row, seedStore } from "./harness";

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.scrollIntoView = () => {};
  document.elementFromPoint = () => null;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
});
beforeEach(() => {
  localStorage.clear();
});
afterEach(() => {
  vi.restoreAllMocks();
});

const USER_SCOPE = "user:m1";
const dictationSettings = (over: Partial<DictationSettings>): DictationSettings => ({
  enabled: false,
  modelId: "base",
  saveAudio: false,
  retention: "30d",
  meetingEnabled: false,
  meetingConsentAccepted: false,
  silenceAutoStop: true,
  ...over,
});
const para = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
const doc = (...texts: string[]) => ({ type: "doc", content: texts.map(para) });

const note = (id: string, title: string, extra: Record<string, unknown> = {}) =>
  row("notes", id, USER_SCOPE, {
    title,
    mode: "quick",
    tags: [],
    createdAt: new Date(2026, 11, 19, 1, 10).getTime(),
    updatedAt: 1_000,
    ...extra,
  });

const seedNotes = (extra: ReturnType<typeof note>[] = []) =>
  seedStore({
    scopes: ["ws", "team:t1", "team:t2", USER_SCOPE],
    rows: [
      ...ROWS,
      row("memberPrefs", "m1", USER_SCOPE, { memberId: "m1" }),
      note("n1", "Standup", { excerpt: "daily sync with the team", updatedAt: 2_000 }),
      note("n2", "", { mode: "meeting", excerpt: "roadmap review", updatedAt: 3_000 }),
      note("n3", "Archived idea", { archivedAt: 5, updatedAt: 4_000 }),
      ...extra,
    ],
  });

const GET_BODY = getFunctionName(api.notes.getNoteBody);
const SAVE_BODY = getFunctionName(api.notes.saveNoteBody);
const live = (ref: unknown) =>
  getFunctionName(ref as never) === GET_BODY
    ? { rev: 2, headRev: 2, content: doc("Daily sync") }
    : undefined;

const openNotes = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(await screen.findByRole("button", { name: "Notes" }));
  return await screen.findByRole("navigation", { name: "Notes" });
};

const saves = (mutation: ReturnType<typeof vi.fn>) =>
  mutation.mock.calls.filter(([ref]) => getFunctionName(ref as never) === SAVE_BODY);

describe("Notes on the desktop (Layer 1)", () => {
  it("has no axe violations", async () => {
    const user = userEvent.setup();
    await renderShell({ store: await seedNotes(), live });
    const list = await openNotes(user);
    await user.click(within(list).getByRole("button", { name: /Standup/ }));
    await screen.findByRole("button", { name: "Note actions" });
    await expectNoAxeViolations(document.body);
  });

  it("keeps the keyboard contract of the note actions menu", async () => {
    const user = userEvent.setup();
    await renderShell({ store: await seedNotes(), live });
    const list = await openNotes(user);
    await user.click(within(list).getByRole("button", { name: /Standup/ }));
    await screen.findByRole("button", { name: "Note actions" });
    await expectOverlayContract({
      source: "apps/desktop-tauri/src/features/notes/notes-screen.tsx",
      user,
      trigger: () => screen.getByRole("button", { name: "Note actions" }),
      overlay: () => screen.queryByRole("menu"),
    });
  });

  it("lists the live notes newest edit first and filters them by search", async () => {
    const user = userEvent.setup();
    await renderShell({ store: await seedNotes(), live });
    const list = await openNotes(user);

    expect(within(list).getByRole("button", { name: "New note" })).toBeVisible();
    const rows = within(list).getAllByRole("button", { name: /Quick|Meeting/ });
    expect(rows).toHaveLength(2);
    // The untitled meeting note is newest: it shows the `Note · date` fallback and its mode pill.
    expect(rows[0]).toHaveTextContent(/^Note · Dec 19, 01:10Meetingroadmap review$/);
    expect(rows[1]).toHaveTextContent("Standup");
    expect(rows[1]).toHaveTextContent("Quick");
    expect(rows[1]).toHaveTextContent("daily sync with the team");
    expect(within(list).queryByText("Archived idea")).not.toBeInTheDocument();

    await user.type(within(list).getByRole("searchbox", { name: "Search notes" }), "roadmap");
    await waitFor(() => expect(within(list).queryByText("Standup")).not.toBeInTheDocument());
    expect(within(list).getByText("roadmap review")).toBeInTheDocument();
  });

  it("drops the no match message as soon as the search changes", async () => {
    const user = userEvent.setup();
    await renderShell({ store: await seedNotes(), live });
    const list = await openNotes(user);
    const box = within(list).getByRole("searchbox", { name: "Search notes" });
    fireEvent.change(box, { target: { value: "absent" } });
    await within(list).findByText("No notes match your search.");
    fireEvent.change(box, { target: { value: "roadmap" } });
    expect(within(list).queryByText("No notes match your search.")).not.toBeInTheDocument();
    expect(await within(list).findByText("roadmap review")).toBeInTheDocument();
  });

  it("creates a Quick note offline from the panel New note button and opens it with the private badge", async () => {
    const user = userEvent.setup();
    const view = await renderShell({
      store: await seedNotes(),
      live,
      connected: false,
      status: { state: "offline" },
    });
    const list = await openNotes(user);

    const newNote = within(list).getByRole("button", { name: "New note" });
    expect(newNote).toBeVisible();
    // The keycap badge teaches the desktop shortcut (jsdom reads as non-macOS).
    expect(within(newNote).getByText("Ctrl")).toBeVisible();
    expect(within(newNote).getByText("⇧")).toBeVisible();
    expect(within(newNote).getByText("N")).toBeVisible();
    await user.click(newNote);

    await waitFor(() =>
      expect(view.engine.write).toHaveBeenCalledWith(
        expect.objectContaining({ fn: "notes:createNote" }),
      ),
    );
    const created = vi.mocked(view.engine.write).mock.calls[0]![0] as unknown as {
      args: { mode: string; noteId: string };
    };
    expect(created.args.mode).toBe("quick");
    expect(await screen.findByRole("textbox", { name: "Note title" })).toHaveAttribute(
      "placeholder",
      expect.stringMatching(/^Note · [A-Z][a-z]{2} \d{1,2}, \d\d:\d\d$/),
    );
    expect(await screen.findByRole("textbox", { name: "Note body" })).toHaveAttribute(
      "contenteditable",
      "true",
    );
    expect(screen.getByText("Private · Only you")).toBeInTheDocument();
    // The header's mode pill, beside the one in the list row.
    expect(screen.getAllByText("Quick").some((pill) => !list.contains(pill))).toBe(true);
  });

  it("creates a note from the rail New menu", async () => {
    const user = userEvent.setup();
    const view = await renderShell({ store: await seedNotes(), live });
    const list = await openNotes(user);

    await chooseNew(user, "note");
    expect(within(list).getByRole("button", { name: "New note" })).toBeVisible();
    await waitFor(() =>
      expect(view.engine.write).toHaveBeenCalledWith(
        expect.objectContaining({ fn: "notes:createNote" }),
      ),
    );
    expect(await screen.findByRole("textbox", { name: "Note title" })).toBeVisible();
  });

  it("shows a concise empty list and actionable canvas CTAs with the shortcut", async () => {
    const user = userEvent.setup();
    const store = await seedStore({
      scopes: ["ws", "team:t1", "team:t2", USER_SCOPE],
      rows: [...ROWS, row("memberPrefs", "m1", USER_SCOPE, { memberId: "m1" })],
    });
    const view = await renderShell({ store, live });
    const list = await openNotes(user);

    expect(await within(list).findByText("No notes yet.")).toBeInTheDocument();
    expect(within(list).getByRole("button", { name: "New note" })).toBeVisible();

    const main = await screen.findByRole("main");
    expect(within(main).getByText("No note selected.")).toBeInTheDocument();
    const canvasNew = within(main).getByRole("button", { name: "New note" });
    expect(canvasNew).toBeVisible();
    expect(within(canvasNew).getByText("Ctrl")).toBeVisible();
    expect(within(canvasNew).getByText("⇧")).toBeVisible();
    expect(within(canvasNew).getByText("N")).toBeVisible();
    expect(within(main).getByRole("button", { name: "Record a meeting" })).toBeVisible();

    await user.click(canvasNew);
    await waitFor(() =>
      expect(view.engine.write).toHaveBeenCalledWith(
        expect.objectContaining({ fn: "notes:createNote" }),
      ),
    );
    expect(await screen.findByRole("textbox", { name: "Note title" })).toBeVisible();
  });

  it("with dictation off, the empty canvas Record a meeting opens a plain note and says dictation is off", async () => {
    const user = userEvent.setup();
    const start = vi.spyOn(commands, "dictationStart");
    vi.spyOn(commands, "dictationGetSettings").mockResolvedValue(
      dictationSettings({ enabled: false }),
    );
    const view = await renderShell({ store: await seedNotes(), live });
    await openNotes(user);
    const main = await screen.findByRole("main");

    await user.click(within(main).getByRole("button", { name: "Record a meeting" }));
    await waitFor(() =>
      expect(view.engine.write).toHaveBeenCalledWith(
        expect.objectContaining({ fn: "notes:createNote" }),
      ),
    );
    expect(await screen.findByRole("textbox", { name: "Note title" })).toBeVisible();
    expect(await screen.findByText("Dictation is off. Turn it on in Settings.")).toBeVisible();
    expect(start).not.toHaveBeenCalled();
  });

  it("with dictation on, the empty canvas Record a meeting creates a note and runs the record path (the replica has no profile key, so it ends in the workspace-not-open error)", async () => {
    const user = userEvent.setup();
    const start = vi.spyOn(commands, "dictationStart").mockResolvedValue(null);
    vi.spyOn(commands, "dictationGetSettings").mockResolvedValue(
      dictationSettings({ enabled: true }),
    );
    const view = await renderShell({ store: await seedNotes(), live });
    await openNotes(user);
    const main = await screen.findByRole("main");

    await user.click(within(main).getByRole("button", { name: "Record a meeting" }));
    await waitFor(() =>
      expect(view.engine.write).toHaveBeenCalledWith(
        expect.objectContaining({ fn: "notes:createNote" }),
      ),
    );
    expect(
      await screen.findByText(/Dictation could not run: The workspace is not open yet/),
    ).toBeVisible();
    expect(start).not.toHaveBeenCalled();
    expect(screen.queryByText("Dictation is off. Turn it on in Settings.")).not.toBeInTheDocument();
  });

  it("saves typed text over the revision when online, on blur", async () => {
    const user = userEvent.setup();
    const mutation = vi.fn(async (...args: unknown[]) => {
      void args;
      return { rev: 3 };
    });
    await renderShell({ store: await seedNotes(), live, mutation });
    const list = await openNotes(user);
    await user.click(within(list).getByRole("button", { name: /Standup/ }));

    const body = await screen.findByRole("textbox", { name: "Note body" });
    await waitFor(() => expect(body).toHaveTextContent("Daily sync"));
    await user.click(body);
    await user.keyboard("More ");
    await user.click(screen.getByRole("textbox", { name: "Note title" }));

    await waitFor(() => expect(saves(mutation)).toHaveLength(1));
    const [, args] = saves(mutation)[0] as unknown as [
      unknown,
      { noteId: string; baseRev: number; content: unknown },
    ];
    expect(args.noteId).toBe("n1");
    expect(args.baseRev).toBe(2);
    expect(JSON.stringify(args.content)).toContain("More");
  });

  it("saves a typed title when a keyboard shortcut leaves the note before the input blurs", async () => {
    const user = userEvent.setup();
    const mutation = vi.fn(async (...args: unknown[]) => {
      void args;
      return { rev: 3 };
    });
    await renderShell({ store: await seedNotes(), live, mutation });
    const list = await openNotes(user);
    await user.click(within(list).getByRole("button", { name: /Standup/ }));

    const title = await screen.findByRole("textbox", { name: "Note title" });
    await user.click(title);
    await user.keyboard(" renamed");
    await user.keyboard("{Alt>}{ArrowLeft}{/Alt}");

    // Back to the list: the renamed note is there (the write was queued before the view went away).
    const back = await screen.findByRole("navigation", { name: "Notes" });
    expect(await within(back).findByRole("button", { name: /Standup renamed/ })).toBeVisible();
  });

  it("keeps typed text as an offline draft when the connection is down", async () => {
    const user = userEvent.setup();
    const mutation = vi.fn(async () => ({ rev: 3 }));
    const store = await seedNotes();
    // The note was opened online once, so its body is stored for the merge base.
    await store.applyBatch({
      upserts: [
        {
          table: "bodies",
          id: "n1",
          scopeKey: USER_SCOPE,
          rev: 2,
          data: { rootId: "n1", rev: 2, headRev: 2, schemaVersion: 1, content: doc("Daily sync") },
        },
      ],
      deletes: [],
    });
    await renderShell({
      store,
      live,
      mutation,
      connected: false,
      status: { state: "offline" },
    });
    const list = await openNotes(user);
    await user.click(within(list).getByRole("button", { name: /Standup/ }));

    const body = await screen.findByRole("textbox", { name: "Note body" });
    await waitFor(() => expect(body).toHaveTextContent("Daily sync"));
    await user.click(body);
    await user.keyboard("Offline ");
    await user.click(screen.getByRole("textbox", { name: "Note title" }));

    await waitFor(async () => {
      const draft = await store.getOfflineNoteDraft("n1");
      expect(JSON.stringify(draft?.draftContent)).toContain("Offline");
      expect(draft?.baseBodyRev).toBe(2);
    });
    expect(saves(mutation)).toHaveLength(0);
    expect(screen.getByText(/You are offline: your edits stay on this device/)).toBeInTheDocument();
  });

  it("says a note never opened online has no text offline", async () => {
    const user = userEvent.setup();
    await renderShell({
      store: await seedNotes(),
      live,
      connected: false,
      status: { state: "offline" },
    });
    const list = await openNotes(user);
    await user.click(within(list).getByRole("button", { name: /Standup/ }));

    expect(
      await screen.findByText(
        "This note's text is not available offline on this device until it is opened once online.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "Note body" })).not.toBeInTheDocument();
  });

  const bigDraft = (paragraphs: number) => ({
    noteId: "n1",
    scopeKey: USER_SCOPE,
    baseBodyRev: 2,
    baseContent: doc("Daily sync"),
    draftContent: doc(...Array.from({ length: paragraphs }, () => "x".repeat(900))),
    updatedAt: 9,
  });

  it("warns near the size limit and errors past it, never dropping the text", async () => {
    const user = userEvent.setup();
    const store = await seedNotes();
    await store.putOfflineNoteDraft(bigDraft(510));
    await renderShell({ store, live, connected: false, status: { state: "offline" } });
    const list = await openNotes(user);
    await user.click(within(list).getByRole("button", { name: /Standup/ }));
    expect(await screen.findByText(/close to the size limit/)).toBeInTheDocument();
    expect(screen.queryByText(/too large to sync/)).not.toBeInTheDocument();
  });

  it("shows the error banner when a draft is over the limit and keeps it", async () => {
    const user = userEvent.setup();
    const store = await seedNotes();
    await store.putOfflineNoteDraft(bigDraft(570));
    await renderShell({ store, live, connected: false, status: { state: "offline" } });
    const list = await openNotes(user);
    await user.click(within(list).getByRole("button", { name: /Standup/ }));

    expect(
      await screen.findByText(
        "This note is too large to sync; the text is kept on this device. Start a new note to continue.",
      ),
    ).toBeInTheDocument();
    expect((await store.getOfflineNoteDraft("n1"))?.draftContent).toEqual(
      bigDraft(570).draftContent,
    );
  });

  it("warns about note drafts of a scope the member lost, and exports them", async () => {
    const user = userEvent.setup();
    const store = await seedNotes();
    await store.putOfflineNoteDraft({
      noteId: "gone1",
      scopeKey: "user:old",
      baseBodyRev: 1,
      baseContent: doc("a"),
      draftContent: doc("Lost words"),
      updatedAt: 9,
    });
    const created = vi.fn(() => "blob:note");
    URL.createObjectURL = created;
    URL.revokeObjectURL = vi.fn();
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    await renderShell({ store, live });
    await openNotes(user);

    const notice = await screen.findByRole("region", {
      name: "Offline notes you can no longer sync",
    });
    expect(notice).toHaveTextContent("Offline text of note gone1");
    await user.click(within(notice).getByRole("button", { name: "Export" }));

    expect(created).toHaveBeenCalledTimes(1);
    expect(click).toHaveBeenCalled();
    // Exporting never deletes: only Discard does.
    expect(await store.getOfflineNoteDraft("gone1")).not.toBeNull();
    await user.click(within(notice).getByRole("button", { name: "Discard" }));
    await act(async () => {});
    await waitFor(async () => expect(await store.getOfflineNoteDraft("gone1")).toBeNull());
  });
});

const TRAY_PROFILE = "0123456789abcdef0123456789abcdef";
const seedNotesWithProfile = async (extra: ReturnType<typeof note>[] = []) => {
  const store = await seedNotes(extra);
  Object.assign(store, { key: TRAY_PROFILE });
  return store;
};
const openNote = (
  noteId: string,
  overrides: Partial<Omit<OpenNoteRequest, "kind" | "noteId">> = {},
): OpenNoteRequest => ({
  kind: "openNote",
  noteId,
  profileKey: TRAY_PROFILE,
  expiresAtMs: Date.now() + 30_000,
  ...overrides,
});

describe("opening a note by id from the tray", () => {
  it("switches from another screen to Notes on the exact note", async () => {
    const store = await seedNotesWithProfile([note("tray-open", "Tray target")]);
    const view = await renderShell({ store, live, landing: "home" });
    await waitFor(() => expect(view.tabs().state).not.toBeNull());
    expect(view.tabs().active?.location.kind).toBe("home");

    act(() => noteActionBus.request(openNote("tray-open")));
    expect(await screen.findByRole("navigation", { name: "Notes" })).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "Note title" })).toHaveValue("Tray target"),
    );
  });

  it("focuses the tab that already shows the note instead of opening a second one", async () => {
    const store = await seedNotesWithProfile([note("already-open", "Already open")]);
    const view = await renderShell({ store, live });
    await waitFor(() => expect(view.tabs().state).not.toBeNull());
    act(() => {
      view.tabs().dispatch({
        type: "new-tab",
        location: { kind: "notes", noteId: "already-open" },
        id: "note-tab",
      });
      view.tabs().dispatch({ type: "activate", tabId: "seed-tab" });
    });
    expect(view.tabs().active?.tab.id).toBe("seed-tab");

    act(() => noteActionBus.request(openNote("already-open")));
    await waitFor(() => expect(view.tabs().active?.tab.id).toBe("note-tab"));
    expect(view.tabs().state?.tabs).toHaveLength(2);
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "Note title" })).toHaveValue("Already open"),
    );
  });

  it.each(["new", "record", "open"] as const)(
    "a global %s request goes to the open Notes tab and leaves the tab on screen alone",
    async (request) => {
      const view = await renderShell({ store: await seedNotesWithProfile(), live });
      await waitFor(() => expect(view.tabs().state).not.toBeNull());
      const seedTab = () => view.tabs().state!.tabs.find((tab) => tab.id === "seed-tab")!;
      const before = seedTab().history;
      act(() => {
        view.tabs().dispatch({
          type: "new-tab",
          location: { kind: "notes", noteId: null },
          id: "notes-tab",
        });
        view.tabs().dispatch({ type: "activate", tabId: "seed-tab" });
      });

      act(() => noteActionBus.request(request));
      await waitFor(() => expect(view.tabs().active?.tab.id).toBe("notes-tab"));
      expect(view.tabs().state?.tabs).toHaveLength(2);
      expect(seedTab().history).toEqual(before);
    },
  );

  it("shows the not-found message when the note no longer exists", async () => {
    await renderShell({ store: await seedNotesWithProfile(), live });
    act(() => noteActionBus.request(openNote("gone-tray")));
    expect(
      await screen.findByText("Note not found, or it is not available on this device."),
    ).toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "Notes" })).toBeInTheDocument();
  });

  it("delivers a request parked before the shell subscribed", async () => {
    const store = await seedNotesWithProfile([note("parked-note", "Parked target")]);
    noteActionBus.request(openNote("parked-note"));
    await renderShell({ store, live });
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "Note title" })).toHaveValue("Parked target"),
    );
  });

  it("drops a request for another profile or one past its original expiry", async () => {
    const store = await seedNotesWithProfile([note("guarded-note", "Guarded target")]);
    const view = await renderShell({ store, live });
    await waitFor(() => expect(view.tabs().state).not.toBeNull());

    act(() => {
      noteActionBus.request(openNote("guarded-note", { profileKey: "other-profile" }));
      noteActionBus.request(openNote("guarded-note", { expiresAtMs: Date.now() - 1 }));
    });
    await act(async () => {});
    expect(view.tabs().active?.location.kind).toBe("team-issues");
    expect(screen.queryByRole("navigation", { name: "Notes" })).not.toBeInTheDocument();
  });
});
