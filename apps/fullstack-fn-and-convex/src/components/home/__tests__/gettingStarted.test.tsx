import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expectOverlayContract } from "@rumik/web-ui/testing";
import { getFunctionName } from "convex/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { GettingStarted } from "@rumik/domain/onboarding";

const navigate = vi.fn();
const update = vi.fn(async () => {});
let state:
  | { status: "loading" }
  | { status: "absent" }
  | { status: "ready"; progress: GettingStarted };
let queryData: Record<string, unknown> = {};
let agents: unknown[] | undefined = [];

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => navigate }));
vi.mock("@tanstack/react-query", () => ({
  // `convexQuery(ref, args)` builds `queryKey: ["convexQuery", ref, args]`; "skip" disables it.
  useQuery: (options: { queryKey: unknown[]; enabled?: boolean }) => {
    if (options.enabled === false || options.queryKey[2] === "skip") return { data: undefined };
    return { data: queryData[getFunctionName(options.queryKey[1] as never)] };
  },
}));
// The real hook hands out a new `update` whenever the replica row changes; `freshUpdate` mimics it.
let freshUpdate = false;
vi.mock("@rumik/sync-react", () => ({
  useGettingStarted: () => ({
    state,
    update: freshUpdate
      ? (patch: unknown) => (update as (p: unknown) => Promise<void>)(patch)
      : update,
  }),
}));
vi.mock("@/components/directory/directory-support", () => ({
  useWorkspaceAgents: (_workspaceId: string, enabled: boolean) => (enabled ? agents : undefined),
}));

import { useWebSetup } from "../getting-started";

const seeded = (patch: Partial<GettingStarted> = {}): GettingStarted => ({
  role: "engineering",
  done: ["workspace", "teams"],
  skipped: ["invite", "agent"],
  hidden: false,
  boardTipsDone: false,
  startedAt: 1,
  ...patch,
});

const onNewIssue = vi.fn();
function Setup({ isAdmin, hasIssues }: { isAdmin: boolean; hasIssues: boolean }) {
  const { setup, dialog, listAbsent } = useWebSetup({
    slug: "acme",
    workspaceId: "w1",
    isAdmin,
    hasIssues,
    onNewIssue,
  });
  return (
    <>
      {setup === undefined ? null : <button onClick={setup.onClick}>{setup.label}</button>}
      {listAbsent ? <span>No list</span> : null}
      {dialog}
    </>
  );
}
const section = (props: { isAdmin?: boolean; hasIssues?: boolean } = {}) => (
  <Setup isAdmin={props.isAdmin ?? true} hasIssues={props.hasIssues ?? false} />
);
const openSetup = () => fireEvent.click(screen.getByRole("button", { name: /^Setup / }));

beforeEach(() => {
  navigate.mockReset();
  update.mockReset();
  update.mockImplementation(async () => {});
  freshUpdate = false;
  onNewIssue.mockReset();
  queryData = { "members:listMembers": [{ memberId: "m1" }] };
  agents = [];
});

describe("Getting started on Home", () => {
  it("offers the list behind the header's Setup count", () => {
    state = { status: "ready", progress: seeded() };
    render(section());
    expect(screen.queryByRole("region", { name: "Getting started" })).toBeNull();
    expect(screen.getByRole("button", { name: "Setup 2/7" })).toBeVisible();
    openSetup();
    expect(screen.getByRole("region", { name: "Getting started" })).toBeVisible();
  });

  it("lists the seven items, marks the skipped ones and opens each item where it lives", () => {
    state = { status: "ready", progress: seeded() };
    render(section());
    openSetup();
    const card = screen.getByRole("region", { name: "Getting started" });
    const rows = within(card)
      .getAllByRole("button")
      .filter((button) => button.dataset.item);
    // Done first, then engineering's three, then the rest in the default order.
    expect(rows.map((button) => button.dataset.item)).toEqual([
      "workspace",
      "teams",
      "agent",
      "github",
      "keys",
      "invite",
      "issue",
    ]);
    expect(within(card).getAllByText("Skipped in setup")).toHaveLength(2);
    expect(card.textContent).toContain(
      "5 left. The dashed ones are what you skipped during setup.",
    );

    fireEvent.click(screen.getByRole("button", { name: /Connect an agent/ }));
    expect(navigate).toHaveBeenCalledWith({
      to: "/w/$slug/settings/agents",
      params: { slug: "acme" },
    });
    openSetup();
    fireEvent.click(screen.getByRole("button", { name: /Create your first issue/ }));
    expect(onNewIssue).toHaveBeenCalledOnce();
    expect(update).not.toHaveBeenCalled();
  });

  it("latches what live data shows as done once the list is open", async () => {
    state = { status: "ready", progress: seeded() };
    queryData = {
      "members:listMembers": [{ memberId: "m1" }],
      "invitations:listInvitations": [{ invitationId: "inv1" }],
      "github:getSetupStatus": { installation: { installationId: 1 } },
    };
    agents = [{ agentId: "a1" }];
    const { rerender } = render(section({ hasIssues: true }));
    openSetup();
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith({ done: ["invite", "issue", "agent", "github"] }),
    );
    rerender(section({ hasIssues: true }));
    expect(update).toHaveBeenCalledOnce();
  });

  it("retries a refused latch once, not on every render", async () => {
    state = { status: "ready", progress: seeded() };
    update.mockImplementation(async () => {
      throw new Error("refused");
    });
    freshUpdate = true;
    const { rerender } = render(section({ hasIssues: true }));
    openSetup();
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    for (let i = 0; i < 4; i += 1) {
      rerender(section({ hasIssues: true }));
      await Promise.resolve();
    }
    await waitFor(() => expect(update).toHaveBeenCalledTimes(2));
    rerender(section({ hasIssues: true }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(update).toHaveBeenCalledTimes(2);
  });

  it("does not read invitations for a plain member", () => {
    state = { status: "ready", progress: seeded() };
    queryData = {
      "members:listMembers": [{ memberId: "m1" }],
      "invitations:listInvitations": [{ invitationId: "inv1" }],
    };
    render(section({ isAdmin: false }));
    expect(update).not.toHaveBeenCalled();
  });

  it("hides the list and drops the header button", () => {
    state = { status: "ready", progress: seeded() };
    const { rerender } = render(section());
    openSetup();
    fireEvent.click(screen.getByRole("button", { name: "Hide Getting started" }));
    expect(update).toHaveBeenCalledWith({ hidden: true });

    state = { status: "ready", progress: seeded({ hidden: true }) };
    rerender(section());
    expect(screen.queryByRole("button", { name: /^Setup / })).toBeNull();
    expect(screen.queryByRole("region", { name: "Getting started" })).toBeNull();
  });

  it("practices the four shortcuts in a dialog with the keyboard contract", async () => {
    state = { status: "ready", progress: seeded() };
    render(section());
    openSetup();
    const setupDialog = screen.getByRole("dialog");
    await waitFor(() => expect(setupDialog.contains(document.activeElement)).toBe(true));
    await expectOverlayContract({
      source: "packages/web-ui/src/components/rumik/getting-started-panel.tsx",
      trigger: () => screen.getByRole("button", { name: /Learn four keys/ }),
      overlay: () => screen.queryByRole("dialog", { name: "Learn four keys" }),
      modal: true,
    });
    expect(update).not.toHaveBeenCalled();
  });

  it("marks keys done once the four shortcuts are practiced", () => {
    state = { status: "ready", progress: seeded() };
    render(section());
    openSetup();
    fireEvent.click(screen.getByRole("button", { name: /Learn four keys/ }));
    const dialog = screen.getByRole("dialog", { name: "Learn four keys" });
    for (const label of [
      "Create a new issue",
      "Open the command menu",
      "Search everything, locally",
    ]) {
      fireEvent.click(within(dialog).getByRole("button", { name: new RegExp(label) }));
    }
    expect(update).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: /Go to Issues/ }));
    expect(update).toHaveBeenCalledWith({ done: ["keys"] });
  });

  it("opens the setup dialog with the keyboard contract", async () => {
    state = { status: "ready", progress: seeded() };
    render(section());
    await expectOverlayContract({
      source: "apps/fullstack-fn-and-convex/src/components/home/getting-started.tsx",
      trigger: () => screen.getByRole("button", { name: /^Setup / }),
      overlay: () => screen.queryByRole("dialog"),
      modal: true,
    });
  });

  it("offers nothing without a list, or once a hidden list is complete", () => {
    state = { status: "absent" };
    const { rerender } = render(section());
    expect(screen.getByText("No list")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
    state = {
      status: "ready",
      progress: seeded({
        hidden: true,
        done: ["workspace", "teams", "invite", "keys", "issue", "agent", "github"],
      }),
    };
    rerender(section());
    expect(screen.queryByText("No list")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });
});
