import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { WorkspaceSwitcher, type SwitcherDeploymentGroup } from "../workspace-switcher";

const cloudGroup: SwitcherDeploymentGroup = {
  id: "default",
  name: "Rumik Cloud",
  mode: "cloud",
  hostLabel: "Hosted by Rumik",
  logoUrl: null,
  deploymentOrigin: "https://cloud.convex.site",
  email: "ada@example.com",
  hasSession: true,
  workspaces: [
    { id: "w1", name: "Acme", current: true },
    { id: "w2", name: "Beta", current: false },
  ],
};

const selfHostedGroup: SwitcherDeploymentGroup = {
  id: "personal",
  name: "Personal",
  mode: "self-hosted",
  hostLabel: "personal.convex.site",
  logoUrl: null,
  deploymentOrigin: "https://personal.convex.site",
  email: "ada@personal.dev",
  hasSession: false,
  workspaces: [{ id: "w3", name: "Personal Workspace", current: false }],
};

function setup(groups: readonly SwitcherDeploymentGroup[] = [cloudGroup, selfHostedGroup]) {
  const props = {
    groups,
    onSelect: vi.fn(),
    onAdd: vi.fn(),
    onSettings: vi.fn(),
    onSignOut: vi.fn(),
  };
  render(<WorkspaceSwitcher {...props} />);
  return props;
}

const trigger = () => screen.getByTestId("workspace-switcher-trigger");
const popover = () => document.querySelector<HTMLElement>('[data-slot="popover-content"]')!;

describe("WorkspaceSwitcher", () => {
  it("opens from the workspace mark with grouped deployments, statuses and actions", async () => {
    const user = userEvent.setup();
    const props = setup();
    expect(trigger()).toHaveAccessibleName("Acme, switch workspace");
    expect(trigger()).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("Workspaces on this device")).toBeNull();

    await user.click(trigger());
    expect(screen.getByText("Workspaces on this device")).toBeInTheDocument();
    expect(screen.getByText("Rumik Cloud")).toBeInTheDocument();
    expect(screen.getByText("Hosted by Rumik")).toBeInTheDocument();
    expect(screen.getByText("Personal")).toBeInTheDocument();
    expect(screen.getByText("personal.convex.site")).toBeInTheDocument();
    expect(screen.getAllByText("Cloud").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Self-hosted").length).toBeGreaterThan(0);

    const current = within(popover()).getByRole("button", { name: /^Acme/ });
    expect(current).toHaveAttribute("aria-current", "true");
    expect(within(current).getByRole("img", { name: "Current workspace" })).toBeInTheDocument();
    expect(within(popover()).getByRole("button", { name: /^Beta/ })).not.toHaveAttribute(
      "aria-current",
    );
    expect(
      within(popover()).getByRole("button", { name: /^Personal Workspace/ }),
    ).toHaveTextContent("Sign in");

    await user.click(within(popover()).getByRole("button", { name: /^Beta/ }));
    expect(props.onSelect).toHaveBeenCalledWith("default", "w2");
    await waitFor(() =>
      expect(screen.queryByText("Workspaces on this device")).not.toBeInTheDocument(),
    );
    expect(trigger()).toHaveAttribute("aria-expanded", "false");

    await user.click(trigger());
    await user.click(within(popover()).getByRole("button", { name: "+ Add a workspace" }));
    expect(props.onAdd).toHaveBeenCalledTimes(1);
    await user.click(trigger());
    await user.click(within(popover()).getByRole("button", { name: "Workspace settings" }));
    expect(props.onSettings).toHaveBeenCalledTimes(1);
    await user.click(trigger());
    await user.click(within(popover()).getByRole("button", { name: "Sign out of Acme" }));
    expect(props.onSignOut).toHaveBeenCalledTimes(1);
  });

  it("names the workspace in the title bar and opens the same switcher", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(
      <WorkspaceSwitcher
        placement="title-bar"
        groups={[cloudGroup]}
        onSelect={onSelect}
        onAdd={vi.fn()}
        onSettings={vi.fn()}
        onSignOut={vi.fn()}
      />,
    );
    expect(trigger()).toHaveTextContent("Acme");
    expect(trigger()).toHaveAccessibleName("Acme, switch workspace");
    await user.click(trigger());
    await user.click(within(popover()).getByRole("button", { name: /^Beta/ }));
    expect(onSelect).toHaveBeenCalledWith("default", "w2");
  });

  it("names the active deployment, not the first, while no workspace is current", () => {
    setup([
      { ...cloudGroup, workspaces: [] },
      { ...selfHostedGroup, active: true, workspaces: [] },
    ]);
    expect(trigger()).toHaveAccessibleName("Personal, switch workspace");
  });

  it("shows a deployment with no cached workspaces as one row that selects the deployment", async () => {
    const user = userEvent.setup();
    const props = setup([{ ...selfHostedGroup, workspaces: [] }]);
    await user.click(trigger());
    expect(screen.getAllByText("Personal").length).toBeGreaterThan(0);
    const row = within(popover()).getByRole("button", { name: /^Personal/ });
    expect(row).toHaveTextContent("Sign in");
    await user.click(row);
    expect(props.onSelect).toHaveBeenCalledWith("personal", null);
  });

  it("never renders a cross-origin logo and keeps its marks as initials", async () => {
    const user = userEvent.setup();
    setup([
      {
        ...cloudGroup,
        logoUrl: "https://tracker.example/pixel.png",
      },
    ]);
    await user.click(trigger());
    expect(document.querySelectorAll("img")).toHaveLength(0);
    expect(within(popover()).getAllByText("A").length).toBeGreaterThan(0);
    expect(within(popover()).getAllByText("B").length).toBeGreaterThan(0);
  });

  it("uses the provided copy and returns focus to the trigger on Escape", async () => {
    const user = userEvent.setup();
    const onSignOut = vi.fn();
    render(
      <WorkspaceSwitcher
        groups={[cloudGroup]}
        onSelect={vi.fn()}
        onAdd={vi.fn()}
        onSettings={vi.fn()}
        onSignOut={onSignOut}
        copy={{
          caption: "Espacios en este dispositivo",
          addWorkspace: "+ Añadir un espacio",
          workspaceSettings: "Ajustes del espacio",
          signIn: "Iniciar sesión",
          currentWorkspace: "Espacio actual",
          switchWorkspace: (name) => `${name}, cambiar de espacio`,
          signOut: (name) => `Cerrar sesión en ${name}`,
        }}
      />,
    );
    trigger().focus();
    await user.keyboard("{Enter}");
    expect(screen.getByText("Espacios en este dispositivo")).toBeInTheDocument();
    expect(trigger()).toHaveAccessibleName("Acme, cambiar de espacio");
    expect(document.querySelector('[data-slot="popover-content"]')).toHaveAttribute(
      "aria-label",
      "Espacios en este dispositivo",
    );
    expect(screen.getByRole("button", { name: "+ Añadir un espacio" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cerrar sesión en Acme" })).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(trigger()).toHaveFocus());
  });
});
