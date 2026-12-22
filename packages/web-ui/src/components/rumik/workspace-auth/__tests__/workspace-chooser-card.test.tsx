import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { WorkspaceChooserCard, type ChooserWorkspaceEntry } from "../workspace-chooser-card";

const entries: ChooserWorkspaceEntry[] = [
  {
    id: "cloud",
    name: "Rumik Cloud",
    logoUrl: null,
    deploymentOrigin: "https://cloud-otter-123.convex.site",
    displayMode: "cloud",
    host: "cloud-otter-123.convex.site",
    lastEmail: "ada@example.com",
    signedIn: true,
  },
  {
    id: "self",
    name: "Acme",
    logoUrl: "https://tracker.example/pixel.png",
    deploymentOrigin: "https://happy-otter-123.convex.site",
    displayMode: "self-hosted",
    host: "happy-otter-123.convex.site",
    lastEmail: null,
    signedIn: false,
  },
];

function renderCard(overrides: Partial<Parameters<typeof WorkspaceChooserCard>[0]> = {}) {
  const props: Parameters<typeof WorkspaceChooserCard>[0] = {
    entries,
    onSelect: vi.fn(),
    onCopyAddress: vi.fn(),
    onRemove: vi.fn(),
    onAdd: vi.fn(),
    onCreateCloudWorkspace: vi.fn(),
    ...overrides,
  };
  return { ...render(<WorkspaceChooserCard {...props} />), props };
}

describe("WorkspaceChooserCard", () => {
  it("renders the exact chooser copy, rows, pills, emails and sign-in status", () => {
    const { container } = renderCard();
    expect(screen.getByRole("heading", { name: "Choose a workspace" })).toBeInTheDocument();
    expect(
      screen.getByText("Each workspace keeps its own sign-in on this device."),
    ).toBeInTheDocument();
    const cloudRow = screen.getByRole("button", { name: /^Rumik Cloud/ });
    expect(cloudRow).toHaveTextContent("Cloud");
    expect(cloudRow).toHaveTextContent("ada@example.com");
    expect(cloudRow).toHaveTextContent("Signed in");
    expect(cloudRow).not.toHaveTextContent("cloud-otter-123.convex.site");
    const selfRow = screen.getByRole("button", { name: /^Acme/ });
    expect(selfRow).toHaveTextContent("Self-hosted");
    expect(selfRow).toHaveTextContent("Not signed in yet");
    expect(selfRow).toHaveTextContent("Sign in again");
    expect(selfRow).toHaveTextContent("happy-otter-123.convex.site");
    expect(container.querySelector("img")).toBeNull();
  });

  it("selects a row and renders the add and Cloud actions", async () => {
    const user = userEvent.setup();
    const { props } = renderCard();
    await user.click(screen.getByRole("button", { name: /^Acme/ }));
    expect(props.onSelect).toHaveBeenCalledWith("self");
    await user.click(screen.getByRole("button", { name: "+ Add a workspace" }));
    expect(props.onAdd).toHaveBeenCalledTimes(1);
    await user.click(
      screen.getByRole("button", { name: "New to Rumik? Create a workspace on Rumik Cloud" }),
    );
    expect(props.onCreateCloudWorkspace).toHaveBeenCalledTimes(1);
  });

  it("opens the overflow menu with copy and remove actions", async () => {
    const user = userEvent.setup();
    const { props } = renderCard();
    const more = screen.getByRole("button", { name: "More for Acme" });
    expect(more).toHaveAttribute("aria-expanded", "false");
    await user.click(more);
    const menu = await screen.findByRole("menuitem", { name: "Copy workspace address" });
    expect(menu).toBeInTheDocument();
    expect(more).toHaveAttribute("aria-expanded", "true");
    await user.click(menu);
    expect(props.onCopyAddress).toHaveBeenCalledWith("self");

    await user.click(screen.getByRole("button", { name: "More for Acme" }));
    await user.click(await screen.findByRole("menuitem", { name: "Sign out and remove" }));
    expect(props.onRemove).toHaveBeenCalledWith("self");
  });

  it("asks for inline confirmation before removing a workspace with unsynced changes", async () => {
    const user = userEvent.setup();
    const { props } = renderCard({
      entries: [{ ...entries[1]!, unsyncedCount: 3 }],
    });
    await user.click(screen.getByRole("button", { name: "More for Acme" }));
    await user.click(await screen.findByRole("menuitem", { name: "Sign out and remove" }));
    expect(props.onRemove).not.toHaveBeenCalled();
    const confirm = document.querySelector("[data-confirm-remove]") as HTMLElement;
    expect(confirm).not.toBeNull();
    expect(confirm).toHaveTextContent("unsynced changes");
    await user.click(within(confirm).getByRole("button", { name: "Cancel" }));
    expect(document.querySelector("[data-confirm-remove]")).toBeNull();
    await user.click(screen.getByRole("button", { name: "More for Acme" }));
    await user.click(await screen.findByRole("menuitem", { name: "Sign out and remove" }));
    const confirmAgain = document.querySelector("[data-confirm-remove]") as HTMLElement;
    await user.click(within(confirmAgain).getByRole("button", { name: "Sign out and remove" }));
    expect(props.onRemove).toHaveBeenCalledWith("self");
  });
});
