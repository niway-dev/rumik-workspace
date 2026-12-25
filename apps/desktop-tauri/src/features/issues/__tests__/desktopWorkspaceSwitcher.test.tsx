import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expectOverlayContract } from "@rumik/web-ui/testing";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderShell, testServersApi } from "./harness";
import type { ServerProfile } from "@/lib/server-profile";

const activeLocation = (shell: Awaited<ReturnType<typeof renderShell>>) =>
  shell.tabs().active!.location;

const cloudProfile: ServerProfile = {
  id: "default",
  label: "Rumik Cloud",
  kind: "trial",
  mode: "cloud",
  convexUrl: "https://x.convex.cloud",
  convexSiteUrl: "https://x.convex.site",
  lastEmail: "ada@acme.test",
  logoUrl: null,
  authMethods: ["password", "google"],
  signup: "open",
  identityFetchedAt: 1,
  cachedWorkspaces: [
    { workspaceId: "w1", name: "Acme", slug: "acme" },
    { workspaceId: "w2", name: "Beta", slug: "beta" },
  ],
};

const personalProfile: ServerProfile = {
  id: "personal",
  label: "Personal",
  kind: "self-hosted",
  mode: "self-hosted",
  convexUrl: "https://personal.convex.cloud",
  convexSiteUrl: "https://personal.convex.site",
  lastEmail: "ada@personal.dev",
  cachedWorkspaces: [{ workspaceId: "w9", name: "Personal Space", slug: "personal-space" }],
};

function popover() {
  return document.querySelector<HTMLElement>('[data-slot="popover-content"]')!;
}

async function openSwitcher(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByTestId("workspace-switcher-trigger"));
  await screen.findByText("Workspaces on this device");
}

beforeEach(() => {
  localStorage.clear();
});

describe("the desktop workspace switcher adapter", () => {
  it("groups workspaces by deployment and routes each action", async () => {
    const user = userEvent.setup();
    const selectProfile = vi.fn();
    const openJoin = vi.fn();
    const switchWorkspace = vi.fn();
    const closeProfile = vi.fn(async () => {});
    const shell = await renderShell({
      chrome: true,
      servers: {
        ...testServersApi(),
        profiles: [cloudProfile, personalProfile],
        activeServerId: "default",
        trustedCloudOrigin: "https://x.convex.site",
        sessionStatus: { default: true, personal: false },
        selectProfile,
        openJoin,
      },
      switchWorkspace,
      closeProfile,
    });

    await openSwitcher(user);
    expect(within(popover()).getByText("Rumik Cloud")).toBeInTheDocument();
    expect(within(popover()).getByText("Hosted by Rumik")).toBeInTheDocument();
    expect(within(popover()).getByText("Personal")).toBeInTheDocument();
    expect(within(popover()).getByText("personal.convex.site")).toBeInTheDocument();
    const current = within(popover()).getByRole("button", { name: /^Acme/ });
    expect(current).toHaveAttribute("aria-current", "true");
    expect(within(popover()).getByRole("button", { name: /^Personal Space/ })).toHaveTextContent(
      "Sign in",
    );

    await user.click(within(popover()).getByRole("button", { name: /^Beta/ }));
    expect(switchWorkspace).toHaveBeenCalledWith("w2");
    expect(localStorage.getItem("rumik.lastWorkspace")).toBe("w2");
    await waitFor(() =>
      expect(screen.queryByText("Workspaces on this device")).not.toBeInTheDocument(),
    );

    await openSwitcher(user);
    await user.click(within(popover()).getByRole("button", { name: /^Personal Space/ }));
    expect(selectProfile).toHaveBeenCalledWith("personal");
    expect(localStorage.getItem("rumik.lastWorkspace:personal")).toBe("w9");

    await openSwitcher(user);
    await user.click(within(popover()).getByRole("button", { name: "+ Add a workspace" }));
    expect(openJoin).toHaveBeenCalledTimes(1);

    await openSwitcher(user);
    await user.click(within(popover()).getByRole("button", { name: "Workspace settings" }));
    await waitFor(() =>
      expect(activeLocation(shell)).toEqual({ kind: "settings", page: "general" }),
    );

    await openSwitcher(user);
    await user.click(within(popover()).getByRole("button", { name: "Sign out of Acme" }));
    expect(closeProfile).toHaveBeenCalledTimes(1);
  });

  it("keeps the cached profile of the deployment it switches to, so its replica opens offline", async () => {
    const user = userEvent.setup();
    const selectProfile = vi.fn();
    localStorage.setItem(
      "rumik.lastProfile:personal",
      JSON.stringify({ userId: "personal-user", workspaceId: "old-workspace" }),
    );
    await renderShell({
      chrome: true,
      servers: {
        ...testServersApi(),
        profiles: [cloudProfile, personalProfile],
        activeServerId: "default",
        trustedCloudOrigin: "https://x.convex.site",
        sessionStatus: { default: true, personal: true },
        selectProfile,
      },
    });

    await openSwitcher(user);
    await user.click(within(popover()).getByRole("button", { name: /^Personal Space/ }));

    expect(selectProfile).toHaveBeenCalledWith("personal");
    expect(localStorage.getItem("rumik.lastWorkspace:personal")).toBe("w9");
    expect(JSON.parse(localStorage.getItem("rumik.lastProfile:personal") ?? "null")).toEqual({
      userId: "personal-user",
      workspaceId: "old-workspace",
    });
  });

  it("keeps the keyboard contract of the sign-out question, and Escape stays signed in", async () => {
    const closeProfile = vi.fn(async () => {});
    await renderShell({ chrome: true, status: { pending: 2 }, closeProfile });
    await screen.findByTestId("workspace-switcher-trigger");
    await expectOverlayContract({
      source: "apps/desktop-tauri/src/features/issues/desktop-workspace-switcher.tsx",
      trigger: () => screen.getByTestId("workspace-switcher-trigger"),
      open: async (user) => {
        await openSwitcher(user);
        await user.click(within(popover()).getByRole("button", { name: "Sign out of Acme" }));
      },
      overlay: () => screen.queryByRole("alertdialog"),
      modal: true,
    });
    expect(closeProfile).not.toHaveBeenCalled();
  });

  it("asks before signing out while changes are still unsynced", async () => {
    const user = userEvent.setup();
    const closeProfile = vi.fn(async () => {});
    await renderShell({
      chrome: true,
      status: { pending: 2 },
      closeProfile,
    });

    await openSwitcher(user);
    await user.click(within(popover()).getByRole("button", { name: "Sign out of Acme" }));
    expect(await screen.findByRole("alertdialog")).toHaveTextContent(
      "2 unsynced changes stay on this device and will sync after you sign back in.",
    );
    expect(closeProfile).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(closeProfile).not.toHaveBeenCalled();

    await openSwitcher(user);
    await user.click(within(popover()).getByRole("button", { name: "Sign out of Acme" }));
    await user.click(await screen.findByRole("button", { name: "Sign out anyway" }));
    await waitFor(() => expect(closeProfile).toHaveBeenCalledTimes(1));
  });
});
