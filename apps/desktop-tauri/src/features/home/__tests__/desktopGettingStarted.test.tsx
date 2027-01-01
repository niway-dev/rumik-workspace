import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import { expectNoAxeViolations } from "@rumik/web-ui/testing";
import type { GettingStarted } from "@rumik/domain/onboarding";
import { beforeEach, describe, expect, it } from "vitest";
import { ROWS, renderShell, row, seedStore } from "@/features/issues/__tests__/harness";

const SCOPES = ["ws", "team:t1", "team:t2", "user:m1"];
const withoutIssues = ROWS.filter((r) => r.table !== "issues");

const seeded = (patch: Partial<GettingStarted> = {}): GettingStarted => ({
  role: "engineering",
  done: ["workspace", "teams"],
  skipped: ["invite", "agent"],
  hidden: false,
  boardTipsDone: false,
  startedAt: 1,
  ...patch,
});

type Options = Parameters<typeof renderShell>[0];

async function renderHome(
  progress: GettingStarted | null,
  { rows = withoutIssues, ...options }: Options & { rows?: typeof ROWS } = {},
) {
  const prefs =
    progress === null
      ? []
      : [row("memberPrefs", "m1", "user:m1", { memberId: "m1", gettingStarted: progress })];
  const store = await seedStore({ scopes: SCOPES, rows: [...rows, ...prefs] });
  const shell = await renderShell({ landing: "home", store, ...options });
  const stored = async () =>
    (await store.listRows("memberPrefs")).find((r) => r.id === "m1")?.data.gettingStarted as
      | GettingStarted
      | undefined;
  return { ...shell, stored };
}

const answers =
  (values: Record<string, unknown>) =>
  (ref: unknown): unknown =>
    values[getFunctionName(ref as never)];

beforeEach(() => localStorage.clear());

describe("Getting started on the desktop Home", () => {
  it("shows the seven items with the desktop's own shortcuts", async () => {
    await renderHome(seeded());
    const card = await screen.findByRole("region", { name: "Getting started" });
    expect(card.querySelectorAll("[data-item]")).toHaveLength(7);
    expect(card.textContent).toContain(
      "5 left. The dashed ones are what you skipped during setup.",
    );
    expect(card.textContent).toContain("G then H");
    await expectNoAxeViolations(document.body);
  });

  it.each([
    [/Create your workspace/, { kind: "workspace" }],
    [/Set up your teams/, { kind: "settings", page: "teams" }],
    [/Invite your people/, { kind: "settings", page: "members" }],
    [/Connect an agent/, { kind: "settings", page: "agents" }],
    [/Connect GitHub/, { kind: "settings", page: "integrations" }],
  ])("opens %s where it lives", async (name, location) => {
    const user = userEvent.setup();
    const shell = await renderHome(seeded());
    await user.click(await screen.findByRole("button", { name }));
    await waitFor(() => expect(shell.tabs().active?.location).toEqual(location));
  });

  it("starts a new issue from its item", async () => {
    const user = userEvent.setup();
    await renderHome(seeded());
    await user.click(await screen.findByRole("button", { name: /Create your first issue/ }));
    expect(await screen.findByTestId("new-issue")).toBeInTheDocument();
  });

  const QUERIES = [
    "agents:listWorkspaceAgents",
    "github:getSetupStatus",
    "invitations:listInvitations",
    "members:listMembers",
  ];
  const asAdmin = (rows: typeof ROWS) =>
    rows.map((r) => (r.id === "m1" ? { ...r, data: { ...r.data, role: "admin" } } : r));
  const recordAsked = () => {
    const asked = new Set<string>();
    const live = (ref: unknown) => {
      const name = getFunctionName(ref as never);
      if (QUERIES.includes(name)) asked.add(name);
      return undefined;
    };
    return { asked, live };
  };

  it("asks for invitations only on behalf of an admin", async () => {
    const member = recordAsked();
    const view = await renderHome(seeded(), { live: member.live });
    await screen.findByRole("region", { name: "Getting started" });
    expect([...member.asked].sort()).toEqual(
      QUERIES.filter((name) => name !== "invitations:listInvitations"),
    );
    view.unmount();

    const admin = recordAsked();
    await renderHome(seeded(), { rows: asAdmin(withoutIssues), live: admin.live });
    await waitFor(() => expect([...admin.asked].sort()).toEqual(QUERIES));
  });

  it("counts an admin's pending invitation as inviting people", async () => {
    const { stored } = await renderHome(seeded(), {
      rows: asAdmin(withoutIssues),
      live: answers({ "invitations:listInvitations": [{ invitationId: "inv1" }] }),
    });
    await waitFor(async () => expect((await stored())?.done).toContain("invite"));
  });

  it("asks the server nothing while offline, even for an admin", async () => {
    const { asked, live } = recordAsked();
    await renderHome(seeded(), {
      rows: asAdmin(withoutIssues),
      status: { state: "offline" },
      live,
    });
    await screen.findByRole("region", { name: "Getting started" });
    expect([...asked]).toEqual([]);
  });

  it("keeps what live data and the replica show as done", async () => {
    const { stored } = await renderHome(seeded(), {
      rows: ROWS,
      live: answers({
        "members:listMembers": [{ memberId: "m1" }, { memberId: "m2" }],
        "agents:listWorkspaceAgents": [{ agentId: "a1", name: "Bot", teams: [] }],
        "github:getSetupStatus": { installation: { installationId: 1 } },
      }),
    });
    await waitFor(async () =>
      expect((await stored())?.done).toEqual(
        expect.arrayContaining(["invite", "issue", "agent", "github"]),
      ),
    );
  });

  it("draws the stored list when the server refuses a query", async () => {
    await renderHome(seeded(), {
      live: (ref) => {
        if (getFunctionName(ref as never) === "github:getSetupStatus") {
          throw new Error("Could not find public function");
        }
        return undefined;
      },
    });
    const card = await screen.findByRole("region", { name: "Getting started" });
    expect(card.querySelector('[data-item="github"]')).toHaveAttribute("data-state", "todo");
  });

  it("marks the keys done once the four desktop shortcuts are practiced", async () => {
    const { stored } = await renderHome(seeded());
    fireEvent.click(await screen.findByRole("button", { name: /Learn four keys/ }));
    const dialog = await screen.findByRole("dialog", { name: "Learn four keys" });
    for (const label of ["Create a new issue", "Open the command menu", "Go to Home"]) {
      fireEvent.click(within(dialog).getByRole("button", { name: new RegExp(label) }));
    }
    fireEvent.click(within(dialog).getByRole("button", { name: /Go to Issues/ }));
    await waitFor(async () => expect((await stored())?.done).toContain("keys"));
  });

  it("hides the card and brings it back from the sidebar", async () => {
    const user = userEvent.setup();
    const { stored } = await renderHome(seeded());
    await user.click(await screen.findByRole("button", { name: "Hide Getting started" }));
    await waitFor(async () => expect((await stored())?.hidden).toBe(true));
    expect(await screen.findByRole("button", { name: "Show it again" })).toBeInTheDocument();
    await user.click(await screen.findByRole("button", { name: /Getting started.*2\/7/ }));
    expect(await screen.findByRole("region", { name: "Getting started" })).toBeInTheDocument();
  });

  it("goes back to Home when the sidebar chip is pressed on another screen", async () => {
    const user = userEvent.setup();
    const shell = await renderHome(seeded({ hidden: true }), {
      landing: { location: { kind: "workspace" } },
    });
    await user.click(await screen.findByRole("button", { name: /Getting started.*2\/7/ }));
    await waitFor(() => expect(shell.tabs().active?.location).toEqual({ kind: "home" }));
  });

  it("speaks the app's language", async () => {
    await renderHome(seeded(), { locale: "es" });
    const card = await screen.findByRole("region", { name: "Primeros pasos" });
    expect(card.textContent).toContain("Conecta un agente");
    expect(card.textContent).not.toContain("Connect");
  });

  it("stays away for a member who never ran the flow", async () => {
    await renderHome(null);
    expect(await screen.findByText(/No private drafts or notes yet/)).toBeInTheDocument();
    expect(screen.queryByText("Getting started")).not.toBeInTheDocument();
  });
});
