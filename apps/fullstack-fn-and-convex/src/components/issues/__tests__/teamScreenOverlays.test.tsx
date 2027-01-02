import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import { useState } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryLocalStore } from "@rumik/infra-sync";
import {
  TEAM_ID,
  TEAM_SCOPE,
  issueRow,
  renderInSync,
  row,
  seedWarmTeam,
  team,
} from "./replicaFixtures";

const mocks = vi.hoisted(() => ({
  me: { data: { me: { memberId: "m1" }, branchNameTemplate: null } as unknown },
  generate: vi.fn(),
  action: vi.fn(),
  saveBody: vi.fn(),
  moveIssue: vi.fn(),
  takeIssue: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
}));

vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: { queryKey: unknown[] }) => {
    const name = getFunctionName(options.queryKey[1] as never);
    return {
      data: name === "workspaces:getWorkspace" ? mocks.me.data : undefined,
      error: null,
      isFetching: false,
      refetch: async () => ({ data: undefined, isError: false }),
    };
  },
}));
vi.mock("convex/react", () => {
  const client = {
    connectionState: () => ({ isWebSocketConnected: true }),
    mutation: vi.fn(async () => ({})),
    action: mocks.action,
  };
  return {
    useConvex: () => client,
    useMutation: (ref: unknown) => {
      switch (getFunctionName(ref as never)) {
        case "attachments:generateUploadUrl":
          return mocks.generate;
        case "bodies:saveBody":
          return mocks.saveBody;
        case "issues:moveIssue":
          return mocks.moveIssue;
        case "issues:takeIssue":
          return mocks.takeIssue;
        default:
          return vi.fn(async () => ({}));
      }
    },
  };
});
vi.mock("sonner", () => ({
  toast: { success: mocks.success, error: mocks.error, message: mocks.success },
}));

import { TeamIssues } from "../team-issues";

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
  document.elementFromPoint = () => null;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
});
beforeEach(() => {
  vi.clearAllMocks();
  mocks.me = { data: { me: { memberId: "m1" }, branchNameTemplate: null } };
  URL.createObjectURL = vi.fn(() => "blob:local-preview");
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => {
  vi.unstubAllGlobals();
  restoreUrlProperty("createObjectURL", originalCreateObjectURL);
  restoreUrlProperty("revokeObjectURL", originalRevokeObjectURL);
});

const PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);
const USER_SCOPE = "user:m1";

const props = {
  workspaceId: "w1",
  team,
  isAdmin: false,
  layout: "list" as const,
  onSearchChange: vi.fn(),
  onOpenIssue: vi.fn(),
  onLeave: vi.fn(),
};

type WriteCall = { fn: string; args: Record<string, unknown> };
const writes = (engine: { write: { mock: { calls: unknown[][] } } }) =>
  engine.write.mock.calls.map(([call]) => call as WriteCall);

/** A screen whose `?peek=` is local state, so closing the peek really closes it. */
function Page({ layout = "list" as "list" | "board" }) {
  const [peek, setPeek] = useState<string | undefined>(undefined);
  return (
    <TeamIssues
      {...props}
      layout={layout}
      peek={peek}
      onSearchChange={(next) => {
        if ("peek" in next) setPeek(next.peek);
      }}
    />
  );
}

async function seedOne(extra: Record<string, unknown> = {}, userScope?: string) {
  const store = new MemoryLocalStore();
  await seedWarmTeam(
    store,
    [issueRow("i1", 1, { title: "Issue i1", sortKey: "a0", ...extra })],
    userScope,
  );
  return store;
}

describe("the team issues screen overlays (web characterization)", () => {
  it("opens a peek, edits through it, closes it and returns focus to the row", async () => {
    const user = userEvent.setup();
    const { engine } = renderInSync(<Page />, await seedOne());
    const rowButton = await screen.findByRole("button", { name: "Issue i1" });
    await user.click(rowButton);
    const peek = await screen.findByRole("complementary", { name: "Issue peek" });

    await user.click(within(peek).getByRole("combobox", { name: /^Priority:/ }));
    await user.click(await screen.findByRole("option", { name: "High" }));
    await waitFor(() => expect(writes(engine)).toHaveLength(1));
    expect(writes(engine)[0]).toMatchObject({
      fn: "issues:updateIssue",
      args: { workspaceId: "w1", issueId: "i1", patch: { priority: 2 } },
    });

    const close = within(peek).getByRole("button", { name: "Close peek" });
    close.focus();
    await user.keyboard("{Escape}");

    await waitFor(() =>
      expect(screen.queryByRole("complementary", { name: "Issue peek" })).not.toBeInTheDocument(),
    );
    await waitFor(() => expect(screen.getByRole("button", { name: "Issue i1" })).toHaveFocus());
  });

  it("saves an unsaved description on Esc and keeps the peek open until the next Esc", async () => {
    const user = userEvent.setup();
    mocks.saveBody.mockResolvedValue({ rev: 1 });
    renderInSync(<Page />, await seedOne());
    await user.click(await screen.findByRole("button", { name: "Issue i1" }));
    const peek = await screen.findByRole("complementary", { name: "Issue peek" });
    const editor = await within(peek).findByRole("textbox", { name: "Description" });
    await waitFor(() => expect(editor).toHaveAttribute("contenteditable", "true"));

    await user.click(editor);
    await user.keyboard("typed notes");
    await user.keyboard("{Escape}");

    await waitFor(() => expect(mocks.saveBody).toHaveBeenCalledTimes(1));
    expect(JSON.stringify(mocks.saveBody.mock.calls[0]![0])).toContain("typed notes");
    expect(screen.getByRole("complementary", { name: "Issue peek" })).toBeInTheDocument();

    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("complementary", { name: "Issue peek" })).not.toBeInTheDocument(),
    );
  });

  it("saves an unsaved description when opening a document closes the peek", async () => {
    const user = userEvent.setup();
    mocks.saveBody.mockResolvedValue({ rev: 1 });
    const store = await seedOne({ specDocId: "d1" }, USER_SCOPE);
    await store.applyBatch({
      upserts: [
        row("teams", TEAM_ID, "ws", { name: "Core", key: "CORE", defaultStatusId: "s1" }),
        row("docs", "d1", TEAM_SCOPE, {
          number: 1,
          title: "Runbook",
          status: "published",
          ownerMemberId: "m1",
          tags: [],
        }),
      ],
      deletes: [],
    });
    const opened = vi.fn();
    function DocsPage() {
      const [peek, setPeek] = useState<string | undefined>("NIW-1");
      const [docs, setDocs] = useState(false);
      if (docs) return <p>Docs screen</p>;
      return (
        <TeamIssues
          {...props}
          layout="list"
          peek={peek}
          slug="acme"
          onSearchChange={(next) => {
            if ("peek" in next) setPeek(next.peek);
          }}
          onOpenDoc={(_target, options) => {
            opened(options);
            setPeek(undefined);
            setDocs(true);
          }}
        />
      );
    }
    renderInSync(<DocsPage />, store);
    const peek = await screen.findByRole("complementary", { name: "Issue peek" });
    const editor = await within(peek).findByRole("textbox", { name: "Description" });
    await waitFor(() => expect(editor).toHaveAttribute("contenteditable", "true"));
    await user.click(editor);
    await user.keyboard("Unsaved description");

    const section = await within(peek).findByRole("region", { name: "Documents" });
    await user.click(await within(section).findByRole("link", { name: /^Runbook/ }));

    expect(await screen.findByText("Docs screen")).toBeInTheDocument();
    expect(opened).toHaveBeenCalledWith({ newTab: false });
    await waitFor(() => expect(mocks.saveBody).toHaveBeenCalledTimes(1));
    expect(JSON.stringify(mocks.saveBody.mock.calls[0]![0])).toContain("Unsaved description");
  });

  it("creates an issue from the team screen form", async () => {
    const user = userEvent.setup();
    const { engine } = renderInSync(<Page />, await seedOne());
    await screen.findByRole("button", { name: "Issue i1" });
    await user.click(screen.getByRole("button", { name: "New issue" }));
    const dialog = await screen.findByRole("dialog", { name: /New issue/ });

    await user.type(within(dialog).getByLabelText("Title"), "Characterized create");
    await user.click(within(dialog).getByRole("button", { name: "Create issue" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(writes(engine)).toHaveLength(1);
    expect(writes(engine)[0]).toMatchObject({
      fn: "issues:createIssue",
      args: { workspaceId: "w1", teamId: TEAM_ID, title: "Characterized create" },
    });
  });

  it("stages a peek title edit in the private draft while Draft mode is on", async () => {
    const user = userEvent.setup();
    const store = await seedOne({ title: "Before" }, USER_SCOPE);
    await store.applyBatch({
      upserts: [
        row("changesets", "c1", USER_SCOPE, {
          status: "open",
          name: "Draft",
          ownerMemberId: "m1",
          opCount: 0,
          updatedAt: 10,
        }),
      ],
      deletes: [],
    });
    const { engine } = renderInSync(<Page />, store);
    const rowButton = await screen.findByRole("button", { name: "Before" });
    await user.click(await screen.findByRole("switch", { name: "My drafts" }));

    await user.click(rowButton);
    const peek = await screen.findByRole("complementary", { name: "Issue peek" });
    const title = within(peek).getByRole("textbox", { name: "Title" });
    await user.clear(title);
    await user.type(title, "Drafted fix");
    await user.tab();

    await waitFor(() => expect(writes(engine)).toHaveLength(1));
    expect(writes(engine)[0]).toMatchObject({
      fn: "changesets:appendChangesetOp",
      scopeKey: USER_SCOPE,
      args: {
        workspaceId: "w1",
        changesetId: "c1",
        op: {
          opType: "update",
          targetId: "i1",
          targetScopeKey: TEAM_SCOPE,
          baseRev: 1,
          patch: { title: "Drafted fix" },
        },
      },
    });
  });

  it("uploads an image attached in the new issue form for the team and the minted issue", async () => {
    const user = userEvent.setup();
    mocks.generate.mockResolvedValue({ uploadUrl: "https://up.test/u", attachmentId: "att-1" });
    mocks.action.mockResolvedValue({
      attachmentId: "att-1",
      contentType: "image/png",
      size: PNG_BYTES.byteLength,
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ storageId: "s1" }), { status: 200 })),
    );
    vi.stubGlobal("XMLHttpRequest", undefined);
    renderInSync(<Page />, await seedOne());
    await screen.findByRole("button", { name: "Issue i1" });
    await user.click(screen.getByRole("button", { name: "New issue" }));
    await screen.findByRole("dialog", { name: /New issue/ });

    const input = screen.getByTestId("attach-file-input");
    await act(async () => {
      fireEvent.change(input, {
        target: { files: [new File([PNG_BYTES], "shot.png", { type: "image/png" })] },
      });
    });

    await waitFor(() => expect(mocks.action).toHaveBeenCalledTimes(1));
    const generateArgs = mocks.generate.mock.calls[0]![0] as Record<string, unknown>;
    expect(generateArgs).toMatchObject({
      workspaceId: "w1",
      teamId: TEAM_ID,
      rootKind: "issue",
      contentType: "image/png",
      fileName: "shot.png",
    });
    const [finalizeRef, finalizeArgs] = mocks.action.mock.calls[0] as [
      unknown,
      Record<string, unknown>,
    ];
    expect(getFunctionName(finalizeRef as never)).toBe("attachments:finalize");
    expect(finalizeArgs).toEqual({
      workspaceId: "w1",
      teamId: TEAM_ID,
      rootKind: "issue",
      rootId: generateArgs.rootId,
      attachmentId: "att-1",
      storageId: "s1",
    });
  });

  it("keeps assign-to-self when the member id arrives after the form opens", async () => {
    const user = userEvent.setup();
    mocks.me = { data: { me: { memberId: "" }, branchNameTemplate: null } };
    let bump = () => {};
    function PageWithRefresh() {
      const [, setTick] = useState(0);
      bump = () => setTick((tick) => tick + 1);
      return <Page />;
    }
    const store = await seedOne();
    await store.applyBatch({
      upserts: [
        row("teams", TEAM_ID, "ws", { name: "Core", key: "CORE", defaultStatusId: "s1" }),
        row("members", "m1", "ws", { displayName: "Ada Lovelace", status: "active" }),
      ],
      deletes: [],
    });
    renderInSync(<PageWithRefresh />, store);
    await screen.findByRole("button", { name: "Issue i1" });
    await user.click(screen.getByRole("button", { name: "New issue" }));
    const dialog = await screen.findByRole("dialog", { name: /New issue/ });
    expect(within(dialog).getByRole("combobox", { name: "Assignee: No assignee" })).toBeVisible();
    act(() => {
      mocks.me = { data: { me: { memberId: "m1" }, branchNameTemplate: null } };
      bump();
    });
    await waitFor(() =>
      expect(
        within(screen.getByRole("dialog", { name: /New issue/ })).getByRole("combobox", {
          name: "Assignee: Ada Lovelace",
        }),
      ).toBeVisible(),
    );
  });
});
