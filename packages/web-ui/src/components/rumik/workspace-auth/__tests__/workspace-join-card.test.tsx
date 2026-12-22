import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import {
  WorkspaceJoinCard,
  WorkspaceJoinOutcomeCard,
  type JoinLookupResult,
} from "../workspace-join-card";

const ORIGIN = "https://happy-otter-123.convex.site";

const found = {
  status: "found",
  identity: { name: "Acme", logoUrl: null },
  deploymentOrigin: ORIGIN,
  displayMode: "self-hosted",
  host: "happy-otter-123.convex.site",
} as const satisfies JoinLookupResult;

function renderCard(overrides: Partial<Parameters<typeof WorkspaceJoinCard>[0]> = {}) {
  const props: Parameters<typeof WorkspaceJoinCard>[0] = {
    onFind: vi.fn(),
    onContinue: vi.fn(),
    onBack: vi.fn(),
    ...overrides,
  };
  return { ...render(<WorkspaceJoinCard {...props} />), props };
}

describe("WorkspaceJoinCard", () => {
  it("renders the exact Join copy, monospace placeholder and disabled Find", () => {
    renderCard();
    expect(screen.getByRole("heading", { name: "Join a workspace" })).toBeInTheDocument();
    expect(
      screen.getByText("Paste the invite link your team sent you, or enter a workspace address."),
    ).toBeInTheDocument();
    const input = screen.getByLabelText("Invite link or workspace address");
    expect(input).toHaveAttribute("placeholder", "rumik.dev/join#…  or  https://…");
    expect(screen.getByRole("button", { name: "Find" })).toBeDisabled();
  });

  it("submits typed input with Find and with Enter", async () => {
    const user = userEvent.setup();
    const { props } = renderCard();
    const input = screen.getByLabelText("Invite link or workspace address");
    await user.type(input, "happy-otter-123");
    const find = screen.getByRole("button", { name: "Find" });
    expect(find).toBeEnabled();
    await user.click(find);
    expect(props.onFind).toHaveBeenLastCalledWith("happy-otter-123");
    await user.type(input, "{Enter}");
    expect(props.onFind).toHaveBeenCalledTimes(2);
  });

  it("shows the found identity card and continues to the workspace", async () => {
    const user = userEvent.setup();
    const { props } = renderCard({ result: found });
    expect(screen.getByText("Acme")).toBeInTheDocument();
    expect(screen.getByText("Self-hosted")).toBeInTheDocument();
    expect(screen.getByText("happy-otter-123.convex.site")).toBeInTheDocument();
    expect(screen.getByText("Found")).toBeInTheDocument();
    expect(document.querySelector("[data-found='true']")).not.toBeNull();
    await user.click(screen.getByRole("button", { name: "Continue to Acme" }));
    expect(props.onContinue).toHaveBeenCalledWith(found);
  });

  it("renders the exact non-Rumik alert, preserves typed input and hides it after editing", async () => {
    const user = userEvent.setup();
    const { rerender, props } = renderCard();
    const input = screen.getByLabelText("Invite link or workspace address");
    await user.type(input, "happy-otter-999");
    await user.click(screen.getByRole("button", { name: "Find" }));
    expect(props.onFind).toHaveBeenLastCalledWith("happy-otter-999");
    rerender(
      <WorkspaceJoinCard
        onFind={props.onFind}
        onContinue={props.onContinue}
        result={{ status: "not-found" }}
      />,
    );
    expect(input).toHaveValue("happy-otter-999");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "No Rumik workspace answers there. Check the link with whoever invited you. The invite may also have expired.",
    );
    expect(input).toBeInTheDocument();
    await user.type(input, "2");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("hides a stale Found result once the input is edited until a new result arrives", async () => {
    const user = userEvent.setup();
    const { props, rerender } = renderCard({
      initialValue: "happy-otter-123",
      result: found,
    });
    expect(screen.getByRole("button", { name: "Continue to Acme" })).toBeInTheDocument();
    const input = screen.getByLabelText("Invite link or workspace address");
    await user.type(input, "-other");
    expect(screen.queryByText("Found")).toBeNull();
    expect(screen.queryByRole("button", { name: "Continue to Acme" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Find" }));
    expect(props.onFind).toHaveBeenLastCalledWith("happy-otter-123-other");
    expect(screen.queryByText("Found")).toBeNull();
    rerender(
      <WorkspaceJoinCard
        initialValue="happy-otter-123"
        onFind={props.onFind}
        onContinue={props.onContinue}
        result={{ ...found }}
      />,
    );
    expect(screen.getByRole("button", { name: "Continue to Acme" })).toBeInTheDocument();
  });

  it("disables Find while probing", async () => {
    const user = userEvent.setup();
    const { rerender, props } = renderCard();
    const input = screen.getByLabelText("Invite link or workspace address");
    await user.type(input, "happy-otter-123");
    rerender(
      <WorkspaceJoinCard
        onFind={props.onFind}
        onContinue={props.onContinue}
        result={{ status: "probing" }}
      />,
    );
    expect(screen.getByRole("button", { name: "Find" })).toBeDisabled();
  });

  it("omits Back when no callback was provided", () => {
    renderCard({ onBack: undefined });
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
  });

  it("shows Back and the external deployment docs link", async () => {
    const user = userEvent.setup();
    const onOpenDocs = vi.fn();
    const { props } = renderCard({ onOpenDocs });
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(props.onBack).toHaveBeenCalledTimes(1);
    const docs = screen.getByRole("link", {
      name: "Setting one up for your team? Host Rumik on your own Convex",
    });
    expect(docs).toHaveAttribute("href", "https://rumik.dev/docs/deployment");
    expect(docs).toHaveAttribute("target", "_blank");
    expect(docs).toHaveAttribute("rel", "noopener noreferrer");
    await user.click(docs);
    expect(onOpenDocs).toHaveBeenCalledTimes(1);
  });

  it("never renders an img for a cross-origin found logo", () => {
    const { container } = renderCard({
      result: {
        ...found,
        identity: { name: "Acme", logoUrl: "https://tracker.example/pixel.png" },
      },
    });
    expect(container.querySelector("img")).toBeNull();
  });

  it("renders a continue link instead of the button when continueHref is given", () => {
    const { props } = renderCard({
      result: found,
      continueHref: "https://app.acme.example/invite/tok",
      continueLabel: "Continue to Acme in browser",
    });
    const link = screen.getByRole("link", { name: "Continue to Acme in browser" });
    expect(link).toHaveAttribute("href", "https://app.acme.example/invite/tok");
    expect(screen.queryByRole("button", { name: "Continue to Acme in browser" })).toBeNull();
    expect(props.onContinue).not.toHaveBeenCalled();
  });

  it("shows a secondary web host, custom continue label and secondary link", async () => {
    const user = userEvent.setup();
    const { props } = renderCard({
      result: { ...found, secondaryHost: "app.acme.example" },
      continueLabel: "Continue to Acme in browser",
      secondaryLabel: "Open in Rumik Desktop",
      secondaryHref: "rumik://join?server=x",
    });
    expect(screen.getByText("app.acme.example")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Continue to Acme in browser" }));
    expect(props.onContinue).toHaveBeenCalledWith(expect.objectContaining({ ...found }));
    expect(screen.getByRole("link", { name: "Open in Rumik Desktop" })).toHaveAttribute(
      "href",
      "rumik://join?server=x",
    );
  });
});

describe("WorkspaceJoinOutcomeCard", () => {
  it("renders the found identity, both hosts and the primary and secondary links", () => {
    render(
      <WorkspaceJoinOutcomeCard
        status="found"
        identity={{ name: "Acme", logoUrl: null }}
        deploymentOrigin={ORIGIN}
        displayMode="self-hosted"
        host="happy-otter-123.convex.site"
        secondaryHost="app.acme.example"
        primaryLabel="Continue to Acme in browser"
        primaryHref="https://app.acme.example/invite/tok"
        secondaryLabel="Open in Rumik Desktop"
        secondaryHref="rumik://join?server=x&token=tok"
      />,
    );
    expect(screen.getByRole("heading", { name: "Join a workspace" })).toBeInTheDocument();
    expect(screen.getByText("Acme")).toBeInTheDocument();
    expect(screen.getByText("happy-otter-123.convex.site")).toBeInTheDocument();
    expect(screen.getByText("app.acme.example")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Continue to Acme in browser" })).toHaveAttribute(
      "href",
      "https://app.acme.example/invite/tok",
    );
    const desktop = screen.getByRole("link", { name: "Open in Rumik Desktop" });
    expect(desktop).toHaveAttribute("href", "rumik://join?server=x&token=tok");
    expect(desktop).not.toHaveAttribute("target");
  });

  it("renders the exact non-Rumik alert for a failed lookup", () => {
    render(<WorkspaceJoinOutcomeCard status="not-found" />);
    expect(screen.getByRole("alert")).toHaveTextContent(
      "No Rumik workspace answers there. Check the link with whoever invited you. The invite may also have expired.",
    );
  });
});
