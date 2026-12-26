import { fireEvent, act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import { useState } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryLocalStore } from "@rumik/infra-sync";
import { I18nProvider, messages } from "@rumik/i18n";
import { SyncContextProvider } from "@rumik/sync-react";
import type { SyncEngine } from "@rumik/application/sync";
import type { LocalRow } from "@rumik/domain/repositories";

type Args = Record<string, any>;

const h = vi.hoisted(() => ({
  queries: {} as Record<string, unknown>,
  mutations: {} as Record<string, (args: Record<string, any>) => unknown>,
  navigate: null as null | ((docId: string | null) => void),
}));

vi.mock("@/features/docs/use-live-query", async () => {
  const { getFunctionName } = await import("convex/server");
  return {
    useLiveQuery: (ref: never, args: unknown) =>
      args === "skip" ? undefined : h.queries[getFunctionName(ref)],
  };
});
const convexClient = vi.hoisted(() => ({
  query: async (ref: never, _args: unknown): Promise<unknown> => {
    const { getFunctionName } = await import("convex/server");
    return h.queries[getFunctionName(ref)];
  },
  mutation: async (ref: never, args: unknown): Promise<unknown> => {
    const { getFunctionName } = await import("convex/server");
    const handler = h.mutations[getFunctionName(ref)];
    if (handler === undefined) throw new Error(`unexpected mutation ${getFunctionName(ref)}`);
    return handler(args as Record<string, unknown>);
  },
  connectionState: () => ({ isWebSocketConnected: true, connectionCount: 1 }),
  // The timeline watches its pages: the answer is there at once.
  watchQuery: (ref: never, _args: unknown) => ({
    onUpdate: () => () => {},
    localQueryResult: () => h.queries[getFunctionName(ref)],
  }),
}));
vi.mock("@/features/sync/desktop-sync-provider", () => ({
  useConvexClient: () => convexClient,
}));
vi.mock("@rumik/sync-react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@rumik/sync-react")>()),
  useDocCollab: () => ({
    active: false,
    presence: undefined,
    flush: async () => "clean" as const,
    hasUnsynced: () => false,
    canMoveSolo: () => true,
  }),
}));

import { DesktopDocsScreen } from "../docs-screen";

const TEAM_ID = "0190a000-0000-7000-8000-000000000001";
const TEAM_SCOPE = `team:${TEAM_ID}`;
const team = { name: "Core", key: "CORE" };

const row = (
  table: string,
  id: string,
  scopeKey: string,
  data: Record<string, unknown>,
  rev = 1,
): LocalRow => ({ table, id, scopeKey, rev, data: { id, scopeKey, rev, ...data } });

function fakeEngine() {
  const listeners = new Set<() => void>();
  // The desktop reads "offline" from the engine's status, not from the browser.
  const idle = { state: "idle", pending: 0, rejected: 0, skippedOps: 0, lastSyncedAt: null };
  let status = idle;
  const engine = {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getStatus: () => status,
    write: vi.fn(async () => {}),
    syncOnce: vi.fn(async () => {}),
    listOrphanedDrafts: async () => [],
    stop: () => {},
  };
  return {
    engine: engine as unknown as SyncEngine,
    emit: () => act(() => listeners.forEach((listener) => listener())),
    setOnline: (online: boolean) => {
      status = online ? idle : { ...idle, state: "offline" };
      listeners.forEach((listener) => listener());
    },
  };
}

async function seedWarmTeam() {
  await store.setAccessState({ accessVersion: 1, scopes: ["ws", TEAM_SCOPE, "user:m1"] });
  for (const scopeKey of ["ws", TEAM_SCOPE, "user:m1"]) {
    await store.applyBatch({ upserts: [], deletes: [], cursor: { scopeKey, seq: 1 } });
  }
}

beforeAll(() => {
  document.elementFromPoint = () => null;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
});

const paragraph = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
const doc = (...texts: string[]) => ({ type: "doc", content: texts.map(paragraph) });

const docView = (extra: Args = {}) => ({
  id: "d1",
  scopeKey: TEAM_SCOPE,
  number: 1,
  key: "DOC-1",
  title: "Runbook",
  status: "draft",
  tags: [] as string[],
  ownerMemberId: "m1",
  access: "write",
  editMode: "publish",
  rev: 1,
  ...extra,
});

type Draft = { id: string; savedAt: number; content: string; base: string; status: string };
const drafts = new Map<string, Draft>();
let clock = 100;
let store: MemoryLocalStore;
let sync: ReturnType<typeof fakeEngine>;

const saveBody = vi.fn();
const saveDocDraft = vi.fn();
const discard = vi.fn();

const draftRows = (draft: Draft) => [
  row(
    "changesets",
    draft.id,
    "user:m1",
    { status: draft.status, source: "app", name: "Runbook", updatedAt: draft.savedAt },
    draft.savedAt,
  ),
  row(
    "changesetOps",
    `op-${draft.id}`,
    "user:m1",
    {
      changesetId: draft.id,
      seq: 1,
      opType: "update",
      targetKind: "doc",
      targetId: "d1",
      targetScopeKey: TEAM_SCOPE,
      baseRev: 3,
      createdAt: 1,
      savedAt: draft.savedAt,
      patch: { contentJson: draft.content, baseContentJson: draft.base },
    },
    draft.savedAt,
  ),
];

/** The member's server draft, delivered to the replica as the next pull would. */
async function deliver(draft: Draft) {
  drafts.set(draft.id, draft);
  await store.applyBatch({ upserts: draftRows(draft), deletes: [] });
  await sync.emit();
}

const openDrafts = () => [...drafts.values()].filter((draft) => draft.status === "open");
const published = () => saveBody.mock.calls.filter(([args]) => (args as Args).publish === true);

beforeEach(async () => {
  vi.clearAllMocks();
  localStorage.clear();
  drafts.clear();
  h.queries = {
    "docs:getDoc": docView(),
    "bodies:getBody": { rev: 3, content: doc("Loaded") },
    "docGrants:listDocGrants": [],
    "teams:listTeams": [{ teamId: TEAM_ID, name: "Core" }],
  };
  saveBody.mockImplementation(async () => ({ rev: 4 }));
  saveDocDraft.mockImplementation(async (args: Args) => {
    clock += 1;
    await deliver({
      id: args.changesetId,
      savedAt: clock,
      content: args.contentJson,
      base: drafts.get(args.changesetId)?.base ?? args.baseContentJson,
      status: "open",
    });
    return { changesetId: args.changesetId, savedAt: clock };
  });
  discard.mockImplementation(async (args: Args) => {
    const draft = drafts.get(args.changesetId);
    if (draft !== undefined) await deliver({ ...draft, status: "discarded" });
    return null;
  });
  h.mutations = {
    "bodies:saveBody": saveBody,
    "changesets:saveDocDraft": saveDocDraft,
    "changesets:discardChangeset": discard,
  };
  store = new MemoryLocalStore();
  await seedWarmTeam();
  await store.applyBatch({
    upserts: [
      row("teams", TEAM_ID, "ws", { key: team.key, name: team.name }),
      row("docs", "d1", TEAM_SCOPE, {
        number: 1,
        title: "Runbook",
        status: "draft",
        ownerMemberId: "m1",
        tags: [],
        editMode: "publish",
      }),
    ],
    deletes: [],
  });
});

afterEach(() => vi.useRealTimers());

let redraw: () => void = () => {};

function renderScreen() {
  sync = fakeEngine();
  function Host() {
    const [count, setCount] = useState(0);
    const [docId, setDocId] = useState<string | null>("d1");
    redraw = () => setCount(count + 1);
    h.navigate = setDocId;
    return (
      <DesktopDocsScreen
        onOpenTrash={vi.fn()}
        workspaceId="w1"
        teamKey="CORE"
        teamId={TEAM_ID}
        location={{ docId, tab: "editor" }}
        onNavigate={(next) => setDocId(next.docId)}
        onOpenIssue={() => {}}
        onBack={() => {}}
        onOpenAgents={() => {}}
      />
    );
  }
  return render(
    <I18nProvider initialLocale="en" messagesByLocale={messages}>
      <SyncContextProvider engine={sync.engine} store={store}>
        <Host />
      </SyncContextProvider>
    </I18nProvider>,
  );
}

const setOnline = (online: boolean) => act(async () => sync.setOnline(online));

const setMode = (editMode: "live" | "publish") =>
  act(async () => {
    h.queries["docs:getDoc"] = docView({ editMode: editMode === "live" ? undefined : editMode });
    redraw();
  });

const bodyBox = () => screen.findByRole("textbox", { name: "Doc body" });
const editableBody = async () => {
  const editor = await bodyBox();
  await waitFor(() => expect(editor).toHaveAttribute("contenteditable", "true"));
  return editor;
};

async function typeInBody(text: string) {
  const user = userEvent.setup();
  await user.click(await editableBody());
  await user.keyboard(text);
  return user;
}

const blur = (user: ReturnType<typeof userEvent.setup>) =>
  user.click(screen.getByRole("textbox", { name: "Doc title" }));

describe("DesktopDocsScreen: a doc in publish mode", () => {
  it("never publishes by typing, blur, reconnect, switching docs, reload or closing the tab", async () => {
    const view = renderScreen();
    const user = await typeInBody("One ");
    await blur(user);
    await waitFor(() => expect(openDrafts()[0]?.content).toContain("One"));

    await setOnline(false);
    await typeInBody("Two ");
    await setOnline(true);
    await waitFor(() => expect(openDrafts()[0]?.content).toContain("Two"));

    await typeInBody("Three ");
    await act(async () => void window.dispatchEvent(new Event("pagehide")));
    await waitFor(() => expect(openDrafts()[0]?.content).toContain("Three"));

    await typeInBody("Four ");
    await act(async () => h.navigate?.(null));
    await waitFor(() => expect(openDrafts()[0]?.content).toContain("Four"));

    view.unmount();
    renderScreen();
    expect(await bodyBox()).toHaveTextContent("Four");

    expect(saveBody).not.toHaveBeenCalled();
    expect(openDrafts()).toHaveLength(1);
  });

  it("says the draft is saved and keeps one device copy out of the server until blur", async () => {
    renderScreen();
    const user = await typeInBody("Mine ");
    expect(screen.getByText("Publish when ready")).toBeInTheDocument();
    expect(saveDocDraft).not.toHaveBeenCalled();
    await blur(user);
    expect(await screen.findByText("Saved in your draft")).toBeInTheDocument();
    await waitFor(() => expect(saveDocDraft).toHaveBeenCalledTimes(1));
  });

  it("splits the published text, and shows the original as the server left it", async () => {
    const heading = (text: string) => ({
      type: "heading",
      attrs: { level: 1 },
      content: [{ type: "text", text }],
    });
    h.queries["bodies:getBody"] = {
      rev: 3,
      content: { type: "doc", content: [paragraph("Intro"), heading("Goals"), heading("Plan")] },
    };
    h.queries["comments:listComments"] = [];
    const splitDoc = vi.fn(async (args: Args) => {
      h.queries["bodies:getBody"] = { rev: 4, content: doc("Intro", "Links") };
      return { folderId: args.folderId, rev: 4 };
    });
    h.mutations["docs:splitDoc"] = splitDoc;
    renderScreen();
    await editableBody();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Document options" }));
    await user.click(await screen.findByRole("menuitem", { name: /Split into documents/ }));
    await user.click(await screen.findByRole("button", { name: "Split into 2 documents" }));

    await waitFor(async () => expect(await bodyBox()).toHaveTextContent("Links"));
    expect(splitDoc).toHaveBeenCalledTimes(1);
    expect(splitDoc.mock.calls[0]![0]).toMatchObject({
      docId: "d1",
      baseRev: 3,
      sections: [
        { from: 1, to: 2, heading: "Goals", title: "Goals" },
        { from: 2, to: 3, heading: "Plan", title: "Plan" },
      ],
    });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(saveBody).not.toHaveBeenCalled();
  });

  it("publishes only when Publish is pressed, then drops the draft and shows the published text", async () => {
    renderScreen();
    const user = await typeInBody("Mine ");
    saveBody.mockImplementation(async (args: Args) => {
      h.queries["bodies:getBody"] = { rev: 4, content: args.content };
      return { rev: 4 };
    });
    await user.click(await screen.findByRole("button", { name: "Publish" }));

    await waitFor(() => expect(published()).toHaveLength(1));
    expect(JSON.stringify(published()[0]![0])).toContain("Mine");
    await waitFor(() => expect(openDrafts()).toHaveLength(0));
    await waitFor(async () => expect(await bodyBox()).toHaveTextContent("Mine"));
    expect(screen.queryByRole("button", { name: "Publish" })).not.toBeInTheDocument();
    expect(await store.getOfflineDraft("d1")).toBeNull();
  });

  it("opens the merge screen when the published text moved under the same lines", async () => {
    renderScreen();
    const user = await typeInBody("Mine ");
    await blur(user);
    await waitFor(() => expect(openDrafts()).toHaveLength(1));
    await act(async () => {
      h.queries["bodies:getBody"] = { rev: 4, content: doc("Their rewrite") };
      redraw();
    });
    expect(
      await screen.findByText(
        "A newer version was published. Your draft is safe and will be merged when you publish.",
      ),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Publish" }));
    expect(await screen.findByText("Choose what stays")).toBeInTheDocument();
    expect(published()).toHaveLength(0);
    expect(openDrafts()).toHaveLength(1);
  });

  it("keeps the draft and says why when publishing is refused", async () => {
    renderScreen();
    const user = await typeInBody("Mine ");
    saveBody.mockRejectedValue(
      Object.assign(new Error("No write access to this document"), {
        data: { code: "FORBIDDEN" },
      }),
    );
    await user.click(await screen.findByRole("button", { name: "Publish" }));
    expect(await screen.findByText("No write access to this document")).toBeInTheDocument();
    expect(openDrafts()).toHaveLength(1);
    expect(discard).not.toHaveBeenCalled();
  });

  it("returns to the published text on Discard", async () => {
    renderScreen();
    const user = await typeInBody("Mine ");
    await blur(user);
    await waitFor(() => expect(openDrafts()).toHaveLength(1));
    await user.click(await screen.findByRole("button", { name: "Discard" }));
    const banner = screen.getByRole("region", { name: "Unpublished changes" });
    await user.click(within(banner).getByRole("button", { name: "Discard draft" }));

    await waitFor(() => expect(openDrafts()).toHaveLength(0));
    await waitFor(async () => expect(await bodyBox()).not.toHaveTextContent("Mine"));
    expect(await bodyBox()).toHaveTextContent("Loaded");
    expect(await store.getOfflineDraft("d1")).toBeNull();
    expect(saveBody).not.toHaveBeenCalled();
  });

  it("lets an edit grantee draft the body", async () => {
    h.queries["docs:getDoc"] = docView({ access: "edit" });
    renderScreen();
    const user = await typeInBody("Granted ");
    await blur(user);
    await waitFor(() => expect(openDrafts()[0]?.content).toContain("Granted"));
    expect(saveBody).not.toHaveBeenCalled();
  });

  it("keeps unsent text private when the mode is switched on under the open editor", async () => {
    h.queries["docs:getDoc"] = docView({ editMode: undefined });
    renderScreen();
    await typeInBody("Unsent ");
    await setMode("publish");
    await act(async () => void window.dispatchEvent(new Event("pagehide")));
    const user = await typeInBody("more ");
    await blur(user);
    await waitFor(() => expect(openDrafts()[0]?.content).toContain("more"));
    expect(openDrafts()[0]?.content).toContain("Unsent");
    expect(saveBody).not.toHaveBeenCalled();
  });

  it("does not publish the draft when the mode is switched off under the open editor", async () => {
    renderScreen();
    await typeInBody("Private ");
    await setMode("live");
    await waitFor(() => expect(openDrafts()[0]?.content).toContain("Private"));
    await waitFor(async () => expect(await bodyBox()).not.toHaveTextContent("Private"));
    expect(saveBody).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Publish" })).toBeInTheDocument();
  });

  it("shows what was just published to someone with no draft", async () => {
    renderScreen();
    await waitFor(async () => expect(await bodyBox()).toHaveTextContent("Loaded"));
    await act(async () => {
      h.queries["bodies:getBody"] = { rev: 4, content: doc("Their publish") };
      redraw();
    });
    await waitFor(async () => expect(await bodyBox()).toHaveTextContent("Their publish"));
    expect(saveDocDraft).not.toHaveBeenCalled();
  });

  it("keeps a save as a draft, with no error, when the mode had just changed", async () => {
    h.queries["docs:getDoc"] = docView({ editMode: undefined });
    saveBody.mockRejectedValue(
      new ConvexError({ code: "CONFLICT", message: "publish only", reason: "PUBLISH_MODE" }),
    );
    renderScreen();
    const user = await typeInBody("Late ");
    await blur(user);
    await waitFor(() => expect(openDrafts()[0]?.content).toContain("Late"));
    expect(screen.queryByText("publish only")).not.toBeInTheDocument();
    expect(published()).toHaveLength(0);
  });

  it("copies text typed offline in live mode to the draft when the mode went on meanwhile", async () => {
    h.queries["docs:getDoc"] = docView({ editMode: undefined });
    saveBody.mockRejectedValue(
      new ConvexError({ code: "CONFLICT", message: "publish only", reason: "PUBLISH_MODE" }),
    );
    renderScreen();
    await editableBody();
    await setOnline(false);
    const user = await typeInBody("Away ");
    await blur(user);
    await waitFor(async () => expect(await store.getOfflineDraft("d1")).not.toBeNull());

    // Back online: the cached answer still says live, so the merge asks and is refused.
    await setOnline(true);
    await setMode("publish");
    await waitFor(() => expect(openDrafts()[0]?.content).toContain("Away"));
    expect(published()).toHaveLength(0);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("changes how edits are shared from the document menu, after asking", async () => {
    const setDocEditMode = vi.fn(async (_args: Args) => ({ rev: 2 }));
    h.mutations["docs:setDocEditMode"] = setDocEditMode;
    const user = userEvent.setup();
    renderScreen();
    await user.click(await screen.findByRole("button", { name: "Document options" }));
    await user.click(await screen.findByRole("menuitemradio", { name: /^Live/ }));
    await user.click(await screen.findByRole("button", { name: "Switch to Live" }));
    expect(setDocEditMode).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: "w1", docId: "d1", mode: "live" }),
    );
  });

  it("does not let an edit grantee change how edits are shared", async () => {
    h.queries["docs:getDoc"] = docView({ access: "edit" });
    const user = userEvent.setup();
    renderScreen();
    await user.click(await screen.findByRole("button", { name: "Document options" }));
    expect(
      await screen.findByText("Only people with full access to this doc can change this."),
    ).toBeInTheDocument();
  });
});

describe("DesktopDocsScreen: going back to a version from the timeline", () => {
  const version = { id: "r1", createdAt: 1, author: { kind: "member", id: "m1" }, source: "save" };

  beforeEach(() => {
    h.queries["docs:listDocRevisions"] = { page: [version], isDone: true, continueCursor: "" };
    h.queries["docs:getDocRevision"] = { revision: version, content: doc("Older text") };
    h.queries["changesets:listDocDraftVersions"] = { page: [], isDone: true, continueCursor: "" };
  });

  const timelinePanel = () => screen.getByRole("complementary", { name: "Timeline" });

  async function goBackToTheVersion(user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getByRole("button", { name: "Timeline" }));
    await user.click(within(timelinePanel()).getByRole("button", { name: /Saved/ }));
    await within(timelinePanel()).findByText("Older text");
    await user.click(
      within(timelinePanel()).getByRole("button", { name: "Go back to this version" }),
    );
  }

  const undoInBody = async () => {
    const editor = await bodyBox();
    act(() => void fireEvent.keyDown(editor, { key: "z", ctrlKey: true }));
  };

  it("saves the old text as a normal edit in live mode, and undo brings the text back", async () => {
    h.queries["docs:getDoc"] = docView({ editMode: undefined });
    saveBody.mockImplementation(async (args: Args) => ({ rev: args.baseRev + 1 }));
    renderScreen();
    const user = await typeInBody("Mine ");
    await goBackToTheVersion(user);

    await waitFor(() => expect(saveBody).toHaveBeenCalledTimes(2));
    const [typed, restored] = saveBody.mock.calls.map(([args]) => args as Args);
    expect(JSON.stringify(typed!.content)).toContain("Mine");
    expect(JSON.stringify(restored!.content)).toContain("Older text");
    expect(restored).not.toHaveProperty("publish");
    await undoInBody();
    expect(await bodyBox()).toHaveTextContent("Mine");
  });

  it("asks first, then puts the old text in the private draft in publish mode", async () => {
    renderScreen();
    const user = await typeInBody("Mine ");
    await blur(user);
    await waitFor(() => expect(openDrafts()[0]?.content).toContain("Mine"));
    await goBackToTheVersion(user);
    expect(await bodyBox()).toHaveTextContent("Mine");

    await user.click(within(timelinePanel()).getByRole("button", { name: "Replace my draft" }));
    await waitFor(() => expect(openDrafts()[0]?.content).toContain("Older text"));
    expect(openDrafts()).toHaveLength(1);
    expect(saveBody).not.toHaveBeenCalled();
  });

  /** One closed draft in the timeline; going back to it is one click, plus the answer when it asks. */
  async function recoverDiscardedDraft(user: ReturnType<typeof userEvent.setup>) {
    const entry = { id: "v1", kind: "discarded", savedAt: 2, expiresAt: Date.now() + 86_400_000 };
    h.queries["changesets:listDocDraftVersions"] = {
      page: [entry],
      isDone: true,
      continueCursor: "",
    };
    h.queries["changesets:getDocDraftVersion"] = {
      ...entry,
      contentJson: JSON.stringify(doc("Discarded text")),
    };
    await user.click(screen.getByRole("button", { name: "Timeline" }));
    await user.click(within(timelinePanel()).getByRole("button", { name: /Closed draft/ }));
    await within(timelinePanel()).findByText("Discarded text");
    await user.click(
      within(timelinePanel()).getByRole("button", { name: "Go back to this version" }),
    );
  }

  it("asks before a discarded draft reaches the readers of a live document", async () => {
    h.queries["docs:getDoc"] = docView({ editMode: undefined });
    renderScreen();
    await editableBody();
    const user = userEvent.setup();
    await recoverDiscardedDraft(user);

    expect(saveBody).not.toHaveBeenCalled();
    expect(await bodyBox()).not.toHaveTextContent("Discarded text");
    await user.click(within(timelinePanel()).getByRole("button", { name: "Show it to everyone" }));
    await waitFor(() => expect(saveBody).toHaveBeenCalledTimes(1));
    expect(JSON.stringify(saveBody.mock.calls[0]![0])).toContain("Discarded text");
    expect(published()).toHaveLength(0);
    expect(JSON.stringify(saveDocDraft.mock.calls)).not.toContain("Discarded text");
  });

  it("recovers a discarded draft in publish mode into a new draft, never the closed one", async () => {
    await deliver({
      id: "cs-old",
      savedAt: 2,
      content: JSON.stringify(doc("Discarded text")),
      base: JSON.stringify(doc("Loaded")),
      status: "discarded",
    });
    renderScreen();
    await editableBody();
    await recoverDiscardedDraft(userEvent.setup());

    await waitFor(() => expect(openDrafts()[0]?.content).toContain("Discarded text"));
    expect(openDrafts()).toHaveLength(1);
    expect(openDrafts()[0]!.id).not.toBe("cs-old");
    expect(drafts.get("cs-old")?.status).toBe("discarded");
    expect(saveBody).not.toHaveBeenCalled();
  });

  it("asks before a discarded draft replaces a newer one", async () => {
    renderScreen();
    const user = await typeInBody("Newer ");
    await blur(user);
    await waitFor(() => expect(openDrafts()[0]?.content).toContain("Newer"));
    await recoverDiscardedDraft(user);
    expect(within(timelinePanel()).getByText(/unpublished changes/)).toBeInTheDocument();
    expect(openDrafts()[0]?.content).toContain("Newer");

    await user.click(within(timelinePanel()).getByRole("button", { name: "Replace my draft" }));
    await waitFor(() => expect(openDrafts()[0]?.content).toContain("Discarded text"));
    expect(openDrafts()).toHaveLength(1);
    expect(saveBody).not.toHaveBeenCalled();

    await undoInBody();
    expect(await bodyBox()).toHaveTextContent("Newer");
  });
});
