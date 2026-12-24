import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { DocRow, ExplorerSection } from "@rumik/domain/docs";
import { DocsLanding, type DocsLandingExplorer, type DocsLandingProps } from "./docs-landing";

const NOW = 1_000_000_000_000;
const ago = (minutes: number) => NOW - minutes * 60_000;

const doc = (
  number: number,
  scopeKey: string,
  title: string,
  minutesAgo: number,
  extra: Partial<DocRow> = {},
): DocRow => ({
  id: `d${number}`,
  number,
  scopeKey,
  title,
  status: "draft",
  ownerMemberId: "me",
  tags: [],
  updatedAt: ago(minutesAgo),
  ...extra,
});

const node = (number: number) => ({
  kind: "doc" as const,
  id: `d${number}`,
  label: "",
  key: `DOC-${number}`,
  status: "draft",
});

const KINDS = { ws: "workspace", "team:T": "team", "user:me": "drafts" } as const;

const section = (scopeKey: keyof typeof KINDS, numbers: number[] = []): ExplorerSection => ({
  kind: KINDS[scopeKey],
  title: scopeKey,
  scopeKey,
  ...(scopeKey === "team:T" ? { teamName: "Web" } : {}),
  nodes: numbers.map(node),
});

const ready = (
  docs: DocRow[],
  sections: ExplorerSection[],
  extra: { complete?: boolean } = {},
): DocsLandingExplorer => ({
  state: "ready",
  complete: true,
  memberId: "me",
  docs,
  sections,
  folders: [{ id: "f1", scopeKey: "ws", name: "Handbook", sortKey: "a" }],
  teams: [{ id: "T", name: "Web" }],
  ...extra,
});

const sections = [section("ws", [1]), section("team:T", [2]), section("user:me", [3])];
const myDocs = [
  doc(1, "ws", "Onboarding guide", 180, { folderId: "f1" }),
  doc(2, "team:T", "", 5),
  doc(3, "user:me", "Private notes", 60 * 48),
];
const withDocs = ready(myDocs, sections);
const empty = ready([], [section("ws"), section("team:T"), section("user:me")]);

const theirs = (number: number, title: string, minutesAgo: number, scopeKey = "ws") =>
  doc(number, scopeKey, title, 60 * 24 * 30, {
    ownerMemberId: "o",
    publishedAt: ago(minutesAgo),
  });

const TEAM_TARGET = { kind: "team", title: "WEB", teamName: "Web" } as const;
const DRAFTS_TARGET = { kind: "drafts", title: "PRIVATE" } as const;

function landing(props: Partial<DocsLandingProps> = {}) {
  const handlers = {
    onNewDoc: vi.fn(),
    onImport: vi.fn(),
    onSearch: vi.fn(),
    onOpen: vi.fn(),
    onOpenTable: vi.fn(),
  };
  const view = render(
    <DocsLanding
      explorer={withDocs}
      offline={false}
      createTarget={DRAFTS_TARGET}
      memberNames={{ o: "Lina Mora" }}
      newMenuKeys="N"
      commandMenuKeys="Ctrl K"
      now={NOW}
      {...handlers}
      {...props}
    />,
  );
  return { ...handlers, ...view, user: userEvent.setup() };
}

const list = (name: string) =>
  within(screen.getByRole("list", { name }))
    .getAllByRole("button")
    .map((row) => row.textContent);

const PICK_UP = "Pick up where you left off";
const FROM_TEAM = "New from your team";

describe("DocsLanding: loading", () => {
  it("shows a quiet placeholder while the explorer is syncing, and nothing to click", () => {
    landing({ explorer: { state: "syncing" } });
    expect(screen.getByRole("status")).toHaveTextContent("Loading docs");
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByRole("heading")).toBeNull();
  });

  it("does not call Docs empty while a team is still downloading", () => {
    landing({ explorer: ready([], [section("ws"), section("user:me")], { complete: false }) });
    expect(screen.getByRole("status")).toHaveTextContent("Loading docs");
    expect(screen.queryByRole("heading")).toBeNull();
  });

  it("shows the home as soon as there is a doc to show, whatever is still downloading", () => {
    landing({ explorer: ready(myDocs, sections, { complete: false }) });
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      "What are you writing today?",
    );
  });
});

describe("DocsLanding: offline before the first download", () => {
  const NOT_HERE =
    "Your docs are not on this device yet. They will appear when you are back online.";

  it.each([
    ["the first scopes never arrived", { state: "syncing" } as const],
    ["a scope is still missing", { ...empty, complete: false }],
  ])("says the docs are not on this device when %s", (_, explorer) => {
    landing({ explorer, offline: true });
    expect(screen.getByRole("status")).toHaveTextContent(NOT_HERE);
    expect(screen.queryByRole("heading")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("claims nothing while the replica has not been read yet", () => {
    landing({ explorer: { state: "syncing", unread: true }, offline: true });
    expect(screen.getByRole("status")).toHaveTextContent("Loading docs…");
  });
});

describe("DocsLanding: home", () => {
  it("starts a doc, imports, searches and opens the table", async () => {
    const { user, onNewDoc, onImport, onSearch, onOpenTable } = landing();
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    const create = screen.getByRole("button", { name: "New doc" });
    expect(create).toHaveTextContent("Untitledstarts privateNew doc");
    expect(create).toHaveAccessibleDescription("starts private");
    await user.click(create);
    await user.click(screen.getByRole("button", { name: "Import Markdown" }));
    await user.click(screen.getByRole("button", { name: "Search docs" }));
    await user.click(screen.getByRole("button", { name: "All docs" }));
    for (const handler of [onNewDoc, onImport, onSearch, onOpenTable]) {
      expect(handler).toHaveBeenCalledTimes(1);
    }
    expect(screen.getByText(/opens the New menu/)).toHaveTextContent(
      "N opens the New menu · Ctrl K finds any doc",
    );
  });

  it("offers no table link when the host has none", () => {
    landing({ onOpenTable: undefined });
    expect(screen.queryByRole("button", { name: "All docs" })).toBeNull();
  });

  it("names the team when the new doc is filed there, and never says it starts private", () => {
    landing({ createTarget: TEAM_TARGET });
    expect(screen.getByRole("button", { name: "New doc" })).toHaveAccessibleDescription(
      "starts in Web",
    );
    expect(document.body).not.toHaveTextContent(/starts private/i);
  });

  it("says nothing about where a doc starts while there is no target", () => {
    landing({ createTarget: undefined });
    expect(screen.getByRole("button", { name: "New doc" })).not.toHaveAccessibleDescription();
    expect(document.body).not.toHaveTextContent(/starts/i);
  });

  it("shows the three latest docs with where they live and when they were edited", async () => {
    const { user, onOpen } = landing({
      explorer: ready(
        [...myDocs, doc(4, "ws", "Fourth", 60 * 24 * 9), doc(5, "team:other", "Elsewhere", 0)],
        sections,
      ),
    });
    expect(list(PICK_UP)).toEqual([
      "WebUntitledEdited 5 min ago",
      "Workspace / HandbookOnboarding guideEdited 3 h ago",
      "PrivatePrivate notesEdited 2 d ago",
    ]);
    await user.click(
      within(screen.getByRole("list", { name: PICK_UP })).getAllByRole("button")[1]!,
    );
    expect(onOpen).toHaveBeenCalledExactlyOnceWith("d1");
  });

  it("lists up to four docs others published, with their owner and a short time", async () => {
    const { user, onOpen } = landing({
      explorer: ready(
        [
          ...myDocs,
          theirs(11, "Launch checklist", 60 * 24 * 4),
          theirs(12, "Onboarding a new dev", 60 * 3, "team:T"),
          theirs(13, "Runbook", 20),
          theirs(14, "", 0),
          theirs(15, "Too old", 60 * 24 * 90),
        ],
        sections,
      ),
    });
    expect(list(FROM_TEAM)).toEqual([
      "LMUntitledWorkspacenow",
      "LMRunbookWorkspace20m",
      "LMOnboarding a new devWeb3h",
      "LMLaunch checklistWorkspace4d",
    ]);
    await user.click(screen.getByRole("button", { name: /Runbook/ }));
    expect(onOpen).toHaveBeenCalledExactlyOnceWith("d13");
  });

  it("names each team row with the owner in full, not their initials", () => {
    landing({ explorer: ready([...myDocs, theirs(13, "Runbook", 20)], sections) });
    expect(
      screen.getByRole("button", { name: "Runbook, by Lina Mora, Workspace, 20m" }),
    ).toBeInTheDocument();
    expect(screen.getByTitle("Lina Mora").closest("[aria-hidden]")).not.toBeNull();
  });

  it.each([
    ["is not read yet", {}],
    ["is blank", { o: "" }],
  ])("shows no initials while the owner's name %s", (_, memberNames) => {
    landing({
      explorer: ready([...myDocs, theirs(13, "Runbook", 20)], sections),
      memberNames,
    });
    expect(list(FROM_TEAM)).toEqual(["RunbookWorkspace20m"]);
    expect(screen.getByRole("button", { name: "Runbook, Workspace, 20m" })).toBeInTheDocument();
  });

  it("hides the team block when nothing of theirs was published", () => {
    landing();
    expect(screen.queryByRole("list", { name: FROM_TEAM })).toBeNull();
    expect(screen.queryByText(FROM_TEAM)).toBeNull();
  });

  it.each([
    [
      "only docs shared with a team",
      [
        {
          kind: "shared",
          title: "SHARED WITH WEB",
          scopeKey: "team:T",
          nodes: [
            {
              kind: "shared",
              id: "d9",
              label: "Ops policy",
              key: "DOC-9",
              status: "published",
              number: 9,
              role: "view",
              sourceLabel: "Ops (shared)",
            },
          ],
        },
      ] satisfies ExplorerSection[],
    ],
    [
      "only empty folders",
      [
        {
          ...section("ws"),
          nodes: [{ kind: "folder", id: "f1", label: "Handbook", children: [] }],
        },
      ] satisfies ExplorerSection[],
    ],
  ])("shows the home without an empty block for a member with %s", (_, only) => {
    landing({ explorer: ready([], only) });
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      "What are you writing today?",
    );
    expect(screen.queryByText(PICK_UP)).toBeNull();
    expect(screen.queryByRole("list")).toBeNull();
  });

  it("disables New doc and Import offline, and says why", async () => {
    const { user, onNewDoc, onSearch, onOpenTable } = landing({ offline: true });
    const create = screen.getByRole("button", { name: "New doc" });
    expect(create).toBeDisabled();
    expect(screen.getByRole("button", { name: "Import Markdown" })).toBeDisabled();
    const reason = screen.getByText(/You are offline/);
    expect(create).toHaveAccessibleDescription(`starts private ${reason.textContent}`);
    await user.click(create);
    await user.click(screen.getByRole("button", { name: "Search docs" }));
    await user.click(screen.getByRole("button", { name: "All docs" }));
    expect(onSearch).toHaveBeenCalledTimes(1);
    expect(onOpenTable).toHaveBeenCalledTimes(1);
    expect(onNewDoc).not.toHaveBeenCalled();
  });
});

describe("DocsLanding: no doc at all", () => {
  it("invites the first doc, from a blank page or from Markdown files", async () => {
    const { user, onNewDoc, onImport } = landing({ explorer: empty });
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Write the first one.");
    expect(
      screen.getByText(
        "Specs, decisions, the things worth keeping. Every doc starts private, so there is no wrong first draft.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: PICK_UP })).toBeNull();
    const blank = screen.getByRole("button", { name: /^Blank page/ });
    expect(blank).toHaveTextContent("Just a title and a cursor.");
    const imports = screen.getByRole("button", { name: /^Import Markdown/ });
    expect(imports).toHaveTextContent("Bring your .md files.");
    expect(imports).not.toHaveTextContent(/folders/);
    await user.click(blank);
    await user.click(imports);
    expect(onNewDoc).toHaveBeenCalledTimes(1);
    expect(onImport).toHaveBeenCalledTimes(1);
  });

  it("states the three facts as the product does them today", () => {
    landing({ explorer: empty });
    for (const text of [
      "Private until you publish",
      "Drafts are yours alone. Publishing is one deliberate step.",
      "Linked to the work",
      "A doc can be the spec of an issue, and the issue links back.",
      "Yours as Markdown",
      "The desktop app can keep your docs as .md files on your disk.",
    ]) {
      expect(screen.getByText(text)).toBeInTheDocument();
    }
  });

  it("never says a new doc starts private when it is filed in a team", () => {
    landing({ explorer: empty, createTarget: TEAM_TARGET });
    expect(
      screen.getByText(
        "Specs, decisions, the things worth keeping. New docs here are filed in Web.",
      ),
    ).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/starts private|private until/i);
    expect(screen.getByText("Private drafts")).toBeInTheDocument();
  });

  it("disables both cards offline, and says why", () => {
    landing({ explorer: empty, offline: true });
    const reason = screen.getByText(/You are offline/);
    for (const name of [/^Blank page/, /^Import Markdown/]) {
      const card = screen.getByRole("button", { name });
      expect(card).toBeDisabled();
      expect(card).toHaveAccessibleDescription(reason.textContent!);
    }
  });
});
