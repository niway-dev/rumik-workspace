import { act, screen, waitFor } from "@testing-library/react";
import { getFunctionName } from "convex/server";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { fakeDictationApi } from "@/features/notes/dictation/fake-dictation-api";
import { ROWS, renderShell, row, seedStore } from "./harness";
import { commits } from "./profiled";

const native = vi.hoisted(() => ({ dictation: null as unknown }));

vi.mock("@/features/notes/dictation/dictation-api", () => ({
  createTauriDictationApi: () => native.dictation,
}));
vi.mock("@/features/notes/dictation/dictation-indicator", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("@/features/notes/dictation/dictation-indicator")>();
  const { useDictation } = await import("@/features/notes/dictation/dictation-provider");
  function HeardProbe() {
    return <output data-testid="heard">{useDictation().snapshot.partial?.text}</output>;
  }
  return {
    ...original,
    DictationIndicator: (props: Parameters<typeof original.DictationIndicator>[0]) => (
      <>
        <original.DictationIndicator {...props} />
        <HeardProbe />
      </>
    ),
  };
});
vi.mock("@/features/issues/team-issues-screen", async (importOriginal) => {
  const original = await importOriginal<typeof import("../team-issues-screen")>();
  const { watched } = await import("./profiled");
  return { ...original, TeamIssuesScreen: watched("issues", original.TeamIssuesScreen) };
});
vi.mock("@/features/notes/notes-screen", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/features/notes/notes-screen")>();
  const { watched } = await import("./profiled");
  return { ...original, DesktopNotesScreen: watched("notes", original.DesktopNotesScreen) };
});
vi.mock("@/features/docs/docs-screen", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/features/docs/docs-screen")>();
  const { watched } = await import("./profiled");
  return { ...original, DesktopDocsScreen: watched("docs", original.DesktopDocsScreen) };
});
// A consumer of the tabs context: it commits whenever the provider publishes a new value.
vi.mock("@/features/tabs/desktop-tab-bar", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/features/tabs/desktop-tab-bar")>();
  const { watched } = await import("./profiled");
  return { ...original, DesktopTabBar: watched("tabs", original.DesktopTabBar) };
});

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.scrollIntoView = () => {};
  document.elementFromPoint = () => null;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
});
beforeEach(() => {
  localStorage.clear();
  native.dictation = fakeDictationApi({ enabled: true }).api;
});

const USER_SCOPE = "user:m1";
const SCOPES = ["ws", "team:t1", "team:t2", USER_SCOPE];
const paragraph = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "Welcome" }] }],
};

// The fake client hands the same object back on every read, as a Convex query result does.
const answers = new Map<string, unknown>([
  [getFunctionName(api.notes.getNoteBody), { rev: 1, headRev: 1, content: paragraph }],
  [getFunctionName(api.bodies.getBody), { rev: 1, content: paragraph }],
  [
    getFunctionName(api.docs.getDoc),
    {
      id: "d1",
      key: "DOC-1",
      title: "Runbook",
      status: "published",
      scopeKey: "ws",
      ownerMemberId: "m1",
      tags: [],
      access: "write",
    },
  ],
]);
const live = (ref: unknown) => answers.get(getFunctionName(ref as never));

const seed = () =>
  seedStore({
    scopes: SCOPES,
    rows: [
      ...ROWS,
      row("memberPrefs", "m1", USER_SCOPE, { memberId: "m1" }),
      row("notes", "n1", USER_SCOPE, {
        title: "Standup",
        mode: "quick",
        tags: [],
        createdAt: 1_000,
        updatedAt: 1_000,
      }),
      row("docs", "d1", "ws", {
        number: 1,
        title: "Runbook",
        status: "published",
        ownerMemberId: "m1",
        tags: [],
      }),
    ],
  });

type Shell = Awaited<ReturnType<typeof renderShell>>;

/** Reads of the store are async: give the ones in flight time to answer and commit. */
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 150)));

/** Writes rows as a sync pull does, then lets every reader read again. */
async function pull(shell: Shell, ...upserts: ReturnType<typeof row>[]) {
  await act(async () => {
    await shell.store.applyBatch({ upserts, deletes: [] });
    shell.emit();
  });
  await settle();
}

/** `i2` is assigned to nobody, linked to no doc and open in no tab. */
const edited = (data: Record<string, unknown>, id = "i2") => {
  const found = ROWS.find((entry) => entry.table === "issues" && entry.id === id)!;
  return { ...found, rev: found.rev + 1, data: { ...found.data, ...data } };
};

async function open(location: NonNullable<Parameters<typeof renderShell>[0]>["landing"]) {
  const shell = await renderShell({
    store: await seed(),
    live,
    chrome: true,
    ...(location === undefined ? {} : { landing: location }),
  });
  await settle();
  await settle();
  return shell;
}

const reset = () => {
  for (const name of Object.keys(commits)) commits[name] = 0;
};

describe("render isolation of the desktop shell", () => {
  it("commits nothing in the shell for partial transcripts", async () => {
    const fake = fakeDictationApi({ enabled: true });
    native.dictation = fake.api;
    await open({ teamId: "t1" });
    await act(async () => fake.emitState("listening", { sessionId: "s1", noteId: "n1" }));
    await settle();
    reset();

    for (let word = 1; word <= 10; word += 1) {
      await act(async () => fake.emitPartial("word ".repeat(word), "n1"));
    }

    expect(screen.getByTestId("heard")).toHaveTextContent("word word word");
    expect({ issues: commits.issues, tabs: commits.tabs }).toEqual({ issues: 0, tabs: 0 });
  });

  it("commits nothing under an open note when an unrelated issue changes", async () => {
    const shell = await open({ location: { kind: "notes", noteId: "n1" } });
    reset();
    await pull(shell, edited({ title: "Write the docs again" }));
    expect({ notes: commits.notes, tabs: commits.tabs }).toEqual({ notes: 0, tabs: 0 });

    // The open tab still follows a rename of its note.
    const note = (await shell.store.getRow("notes", "n1"))!;
    await pull(shell, { ...note, rev: 2, data: { ...note.data, title: "Retro" } });
    expect(shell.tabs().titles.get("seed-tab")).toBe("Retro");
  });

  it("commits nothing under an open doc until a linked issue changes", async () => {
    const shell = await open({ location: { kind: "docs", docId: "d1", tab: "editor" } });
    reset();
    await pull(shell, edited({ title: "Write the docs again" }));
    expect({ docs: commits.docs, tabs: commits.tabs }).toEqual({ docs: 0, tabs: 0 });

    await pull(shell, edited({ specDocId: "d1" }));
    expect(commits.docs).toBeGreaterThan(0);
    expect(await screen.findAllByText(/RUM-8/)).not.toHaveLength(0);
  });

  it.each([
    { screenName: "notes", location: { kind: "notes", noteId: "n1" } },
    { screenName: "docs", location: { kind: "docs", docId: "d1", tab: "editor" } },
    {
      screenName: "issues",
      location: { kind: "team-issues", teamId: "t1", layout: "list", peekIssueId: "i1" },
    },
  ] as const)(
    "commits nothing under $screenName for a sync round that changes nothing",
    async ({ screenName, location }) => {
      const shell = await open({ location });
      reset();
      await act(async () => shell.setStatus({ state: "syncing" }));
      await act(async () => shell.setStatus({ state: "idle" }));
      await settle();
      expect({ screen: commits[screenName], tabs: commits.tabs }).toEqual({ screen: 0, tabs: 0 });
    },
  );

  it.each([
    { screenName: "notes", location: { kind: "notes", noteId: "n1" } },
    { screenName: "docs", location: { kind: "docs", docId: "d1", tab: "editor" } },
  ] as const)(
    "commits nothing under $screenName when an assigned issue is renamed",
    async ({ screenName, location }) => {
      const shell = await open({ location });
      reset();
      // `i1` is assigned to the viewer and in progress: Home's panel counts it.
      await pull(shell, edited({ title: "Fix the sign-in redirect" }, "i1"));
      expect({ screen: commits[screenName], tabs: commits.tabs }).toEqual({ screen: 0, tabs: 0 });

      // A change that moves a count still reaches the shell.
      await pull(shell, edited({ assigneeMemberId: "m1" }));
      expect(commits[screenName]).toBeGreaterThan(0);
    },
  );

  it("follows the peeked issue and drops the title when its team is revoked", async () => {
    const shell = await open({
      location: { kind: "team-issues", teamId: "t1", layout: "list", peekIssueId: "i1" },
    });
    const title = () => shell.tabs().titles.get("seed-tab");
    await waitFor(() => expect(title()).toBe("Engineering · RUM-7"));

    await pull(shell, edited({ number: 41 }, "i1"));
    expect(title()).toBe("Engineering · RUM-41");

    await act(async () => {
      await shell.store.setAccessState({ accessVersion: 2, scopes: ["ws", "team:t2", USER_SCOPE] });
      shell.emit();
    });
    await waitFor(() => expect(title()).toBe("Unavailable"));
  });
});
