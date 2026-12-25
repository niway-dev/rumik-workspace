import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expectNoAxeViolations } from "@rumik/web-ui/testing";
import { getFunctionName } from "convex/server";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { appError } from "@rumik/convex-api/convex/lib/errors";
import {
  renderShell,
  row,
  seedStore,
  testServersApi,
  WORKSPACE_ID,
} from "../../issues/__tests__/harness";

vi.mock("@/lib/open-external-url", () => ({ openExternalUrl: vi.fn() }));

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.scrollIntoView = () => {};
});
beforeEach(() => {
  localStorage.clear();
});

// Obviously fake: a real key is 40 random characters.
const FAKE_KEY = "rmk_FAKE_TEST_KEY_not_a_secret";

const AGENT = {
  id: "a1",
  name: "Claude Code",
  status: "active",
  createdAt: Date.UTC(2026, 0, 5),
  activeKeyCount: 0,
};

const ANSWERS: Record<string, unknown> = {
  [getFunctionName(api.agents.listAgents)]: [AGENT],
  [getFunctionName(api.agents.listAgentKeys)]: [],
  [getFunctionName(api.teams.listTeams)]: [{ teamId: "t1", name: "Engineering", isMember: true }],
};

const ROWS = [
  row("workspaces", WORKSPACE_ID, "ws", { name: "Acme", slug: "acme", issuePrefix: "RUM" }),
  row("teams", "t1", "ws", { key: "ENG", name: "Engineering" }),
  row("members", "m1", "ws", { displayName: "Ada Lovelace", status: "active", role: "member" }),
  row("teamMembers", "tm1", "ws", { teamId: "t1", memberId: "m1", role: "member" }),
];

async function open(
  options: {
    live?: (name: string) => unknown;
    mutation?: (...args: unknown[]) => Promise<unknown>;
    status?: { state: "idle" | "offline" };
    siteUrl?: string;
  } = {},
) {
  const [profile] = testServersApi().profiles;
  const answer = options.live ?? ((name: string) => ANSWERS[name]);
  const view = await renderShell({
    store: await seedStore({ scopes: ["ws", "team:t1", "user:m1"], rows: ROWS }),
    landing: { location: { kind: "settings", page: "agents" } },
    live: (ref) => answer(getFunctionName(ref as never)),
    ...(options.mutation === undefined ? {} : { mutation: options.mutation }),
    ...(options.status === undefined ? {} : { status: options.status }),
    ...(options.siteUrl === undefined
      ? {}
      : { servers: { profiles: [{ ...profile!, convexSiteUrl: options.siteUrl }] } }),
  });
  await screen.findByRole("heading", { level: 1, name: "Agents and keys" });
  return view;
}

async function mint() {
  await userEvent.click(await screen.findByRole("button", { name: "Mint key" }));
  const dialog = await screen.findByRole("dialog");
  await userEvent.click(within(dialog).getByRole("button", { name: "Mint key" }));
  return dialog;
}

const everythingStored = () =>
  [localStorage, sessionStorage]
    .flatMap((storage) =>
      Array.from({ length: storage.length }, (_, index) => storage.getItem(storage.key(index)!)),
    )
    .join("\n");

describe("Agents and keys on the desktop", () => {
  it("lists the member's agents with their keys and has no axe violations", async () => {
    await open();
    expect(await screen.findByRole("heading", { name: "Claude Code" })).toBeInTheDocument();
    expect(screen.getByText("Only you see and manage these")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "New agent" })).toBeInTheDocument();
    await expectNoAxeViolations(document.body);
  });

  it("says agents need a connection when offline, with no control that would fail", async () => {
    const answer = vi.fn(() => undefined);
    await open({ status: { state: "offline" }, live: answer });

    expect(await screen.findByText(/Agents need a connection/)).toBeInTheDocument();
    expect(screen.queryByText("Loading…")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "New agent" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Mint key" })).not.toBeInTheDocument();
    expect(answer).not.toHaveBeenCalledWith(getFunctionName(api.agents.listAgents));
  });

  it("says so when the server refuses the list instead of loading for ever", async () => {
    await open({
      live: () => {
        throw appError("FORBIDDEN", "no");
      },
    });
    expect(await screen.findByText(/The server did not give the agents/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "New agent" })).not.toBeInTheDocument();
  });

  it("keeps the dialog open and says why when the server refuses a write", async () => {
    const mutation = vi.fn(async () => {
      throw appError("VALIDATION", "At most 5 active keys per agent", { field: "keys" });
    });
    await open({ mutation });

    const dialog = await mint();

    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "This agent has the most active keys allowed. Revoke one to mint another.",
    );
    expect(within(dialog).getByLabelText("Label (optional)")).toBeInTheDocument();
  });

  it("refuses a write with a message when the connection drops under an open dialog", async () => {
    const mutation = vi.fn(async () => ({}));
    const view = await open({ mutation });
    await userEvent.click(await screen.findByRole("button", { name: "Mint key" }));
    const dialog = await screen.findByRole("dialog");

    await act(async () => {
      view.setStatus({ state: "offline" });
      view.emit();
    });
    await userEvent.click(within(dialog).getByRole("button", { name: "Mint key" }));

    expect(await within(dialog).findByRole("alert")).toHaveTextContent("This needs a connection.");
    expect(mutation).not.toHaveBeenCalled();
  });

  it("shows a new key once: closing the dialog drops it, and nothing stores it", async () => {
    const mutation = vi.fn(async () => ({ key: FAKE_KEY, keyPrefix: "rmk_FAKE" }));
    await open({ mutation });

    const dialog = await mint();
    expect(await within(dialog).findByLabelText("New key")).toHaveTextContent(FAKE_KEY);
    expect(mutation).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ workspaceId: "w1", agentId: "a1", expiresInDays: 90 }),
    );
    expect(everythingStored()).not.toContain(FAKE_KEY);

    await userEvent.click(within(dialog).getByRole("button", { name: "Done" }));

    await waitFor(() => expect(document.body.textContent).not.toContain(FAKE_KEY));
    expect(everythingStored()).not.toContain(FAKE_KEY);

    // Opening it again starts a new key, not the old one.
    await userEvent.click(screen.getByRole("button", { name: "Mint key" }));
    expect(await screen.findByLabelText("Label (optional)")).toBeInTheDocument();
    expect(document.body.textContent).not.toContain(FAKE_KEY);
  });

  it("points the connect commands at a self-hosted server", async () => {
    await open({ siteUrl: "https://rumik.example.org" });
    await userEvent.click(await screen.findByText("Connect the Rumik CLI"));
    expect(document.body.textContent).toContain("https://rumik.example.org");
  });
});
