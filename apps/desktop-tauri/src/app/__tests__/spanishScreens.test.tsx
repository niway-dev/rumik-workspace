import { act, screen } from "@testing-library/react";
import { getFunctionName } from "convex/server";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { messages } from "@rumik/i18n";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { SETTINGS_PAGE_IDS, TEAM_SETTINGS_PAGE_IDS } from "@rumik/web-ui";
import { renderShell, row, ROWS, seedStore } from "@/features/issues/__tests__/harness";
import type { DesktopLocation } from "@/features/tabs/desktop-location";

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.scrollIntoView = () => {};
});

/** Every message whose Spanish differs and that takes no value: what must not show in Spanish. */
function englishOnly(): Set<string> {
  const english = new Set<string>();
  const spanish = new Set<string>();
  const walk = (en: unknown, es: unknown) => {
    if (typeof en === "string") {
      if (typeof es !== "string") return;
      spanish.add(es);
      if (en !== es && !en.includes("{")) english.add(en);
      return;
    }
    for (const [key, value] of Object.entries(en as object)) {
      walk(value, (es as Record<string, unknown>)[key]);
    }
  };
  walk(messages.en, messages.es);
  return new Set([...english].filter((text) => !spanish.has(text)));
}

/** Words that only English has, for a sentence that never reached the catalogs. */
const ENGLISH_WORDS =
  /\b(the|your|you|and|of|with|this|that|yet|new|all|are|is|not|for|to|no one|open|add|search|loading|Jan|Apr|Aug|Dec|Mon|Tue|Wed|Thu|Fri|Sat|Sun|January|March|June|July|December|today|week)\b/i;

/** What the fixtures wrote: the member's own words, shown as written in any language. */
const DATA = [
  "Fix login redirect",
  "Write the docs",
  "Archived login thing",
  "Offline draft login",
  "Rotate login keys",
  "Ship the product",
  "Where Acme builds.",
  "Release checklist for this week",
];

/** Data that stays as written: the workspace's status and label names, and the draft key. */
const KEPT = new Set(["Todo", "In Progress", "Done", "Open", "Bug", "DRAFT"]);

/** A line to paste in a terminal, on its own or inside a snippet. */
const COMMAND = /^(# export |\$ )?(rumik|RUMIK_|claude mcp|npm|bunx?|npx)\b.*$/gm;

const ATTRIBUTES = [
  "aria-label",
  "aria-description",
  "aria-roledescription",
  "aria-valuetext",
  "title",
  "placeholder",
  "data-placeholder",
  "alt",
];

/** The text a person or a screen reader gets from the window. */
function shownTexts(): string[] {
  const texts: string[] = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode() !== null) {
    const parent = walker.currentNode.parentElement;
    if (parent?.closest("style, script") != null) continue;
    texts.push(walker.currentNode.textContent ?? "");
  }
  for (const element of document.body.querySelectorAll("*")) {
    for (const name of ATTRIBUTES) texts.push(element.getAttribute(name) ?? "");
  }
  return texts.map((text) => text.trim()).filter((text) => text !== "");
}

const ENGLISH = englishOnly();

function englishLeft(): string[] {
  return [
    ...new Set(
      shownTexts().filter((text) => {
        if (KEPT.has(text)) return false;
        if (ENGLISH.has(text)) return true;
        const own = DATA.reduce((rest, value) => rest.replaceAll(value, ""), text).replace(
          COMMAND,
          "",
        );
        return ENGLISH_WORDS.test(own);
      }),
    ),
  ];
}

const rows = [
  ...ROWS,
  row("members", "m1", "ws", { displayName: "Ada Lovelace", status: "active", role: "owner" }),
  row("teamMembers", "tm1", "ws", { teamId: "t1", memberId: "m1", role: "lead" }),
  row("teamMembers", "tm2", "ws", { teamId: "t1", memberId: "m2", role: "member" }),
  row("memberPrefs", "m1", "user:m1", {
    pins: [{ kind: "preset", id: "needs-attention", teamId: "t1" }],
  }),
  row("docs", "d1", "team:t1", {
    title: "Release checklist for this week",
    number: 1,
    status: "published",
    tags: [],
  }),
  row("sprints", "sp1", "team:t1", {
    teamId: "t1",
    number: 1,
    startsOn: "2000-01-01",
    endsOn: "2099-01-14",
  }),
];

const ANSWERS: Record<string, unknown> = {
  [getFunctionName(api.agents.listWorkspaceAgents)]: [],
  [getFunctionName(api.agents.listAgents)]: [],
  [getFunctionName(api.joinRequests.listMyJoinRequests)]: [],
  [getFunctionName(api.joinRequests.listTeamJoinRequests)]: [],
  [getFunctionName(api.invitations.listInvitations)]: [],
  [getFunctionName(api.docGrants.listDocGrants)]: [],
  [getFunctionName(api.members.listMembers)]: [
    {
      memberId: "m1",
      displayName: "Ada Lovelace",
      email: "ada@acme.test",
      role: "owner",
      status: "active",
    },
  ],
};

const issues = (layout: "list" | "board" | "calendar", peekIssueId: string | null = null) =>
  ({ kind: "team-issues", teamId: "t1", layout, peekIssueId }) as const;

const SCREENS: [string, DesktopLocation][] = [
  ["Home", { kind: "home" }],
  ["Home, assigned", { kind: "home", filter: "assigned" }],
  ["Today", { kind: "my-day", view: "today" }],
  ["This week", { kind: "my-day", view: "this-week" }],
  ["Inbox", { kind: "inbox" }],
  ["Issue list", issues("list")],
  ["Issue board", issues("board")],
  ["Issue calendar", issues("calendar")],
  ["Issue peek", issues("list", "i1")],
  ["Docs table", { kind: "docs", docId: null, tab: "table" }],
  ["Docs landing", { kind: "docs", docId: null, tab: "editor", teamId: "t1" }],
  ["Notes", { kind: "notes", noteId: null }],
  ["Workspace", { kind: "workspace" }],
  ["Team", { kind: "team", teamId: "t1" }],
  ["Sprints", { kind: "sprints", teamId: "t1" }],
  ["Calendar", { kind: "calendar" }],
  ...SETTINGS_PAGE_IDS.map((page): [string, DesktopLocation] => [
    `Settings ${page}`,
    { kind: "settings", page },
  ]),
  ...TEAM_SETTINGS_PAGE_IDS.map((page): [string, DesktopLocation] => [
    `Settings ${page}`,
    { kind: "settings", page, teamId: "t1" },
  ]),
];

const es = messages.es;

/** Menus and dialogs: the screen to open them from, and the control that opens them. */
const OVERLAYS: [string, { at: { location: DesktopLocation }; button: string }][] = [
  ["Account menu", { at: { location: { kind: "home" } }, button: es.ui.feedback.account.account }],
  [
    "New status dialog",
    {
      at: { location: { kind: "settings", page: "team-statuses", teamId: "t1" } },
      button: es.settingsTeam.statuses.newStatus,
    },
  ],
  [
    "New team dialog",
    {
      at: { location: { kind: "settings", page: "teams" } },
      button: es.settingsTeam.teams.newTeam,
    },
  ],
];

describe("the desktop screens in Spanish", () => {
  it("show no English of the shared components or the screens", async () => {
    vi.stubEnv("VITE_CONVEX_SITE_URL", "https://acme.convex.site");
    const store = await seedStore({ scopes: ["ws", "team:t1", "team:t2", "user:m1"], rows });
    const view = await renderShell({
      store,
      locale: "es",
      landing: "home",
      live: (ref) => ANSWERS[getFunctionName(ref as never)],
    });
    await screen.findByTestId("rail-home");
    // A pinned preset carries the preset's translated name.
    expect(
      await screen.findByText(new RegExp(`· ${es.ui.issues.presets["needs-attention"]}$`)),
    ).toBeInTheDocument();

    const left: Record<string, string[]> = {};
    for (const [name, location] of SCREENS) {
      await act(async () => view.tabs().dispatch({ type: "navigate", location, id: name }));
      // Lets the replica reads of the new screen settle.
      await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
      const found = englishLeft();
      if (found.length > 0) left[name] = found;
    }
    for (const [name, open] of OVERLAYS) {
      await act(async () => view.tabs().dispatch({ type: "navigate", ...open.at, id: name }));
      const user = userEvent.setup();
      await user.click((await screen.findAllByRole("button", { name: open.button }))[0]!);
      await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
      const found = englishLeft();
      if (found.length > 0) left[name] = found;
      await user.keyboard("{Escape}");
    }
    await act(async () =>
      view.tabs().dispatch({ type: "navigate", location: { kind: "home" }, id: "Command menu" }),
    );
    await userEvent.setup().keyboard("{Control>}k{/Control}");
    await screen.findByRole("dialog");
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    const inMenu = englishLeft();
    if (inMenu.length > 0) left["Command menu"] = inMenu;
    expect(left).toEqual({});
  });
});
