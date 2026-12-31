import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { DevBadge } from "./dev-badge";

describe("DevBadge", () => {
  it("shows DEV and the deployment label with the full URL in the title", () => {
    render(<DevBadge deploymentUrl="https://x.convex.cloud" />);
    const badge = screen.getByText("DEV · x");
    expect(badge).toHaveAttribute("title", "https://x.convex.cloud");
  });

  it("shows the host and port for a local deployment", () => {
    render(<DevBadge deploymentUrl="http://127.0.0.1:3210" />);
    expect(screen.getByText("DEV · 127.0.0.1:3210")).toBeInTheDocument();
  });

  it("shows just DEV when the URL is missing or invalid", () => {
    const { rerender } = render(<DevBadge />);
    expect(screen.getByText("DEV")).toBeInTheDocument();
    expect(screen.getByText("DEV")).not.toHaveAttribute("title");

    rerender(<DevBadge deploymentUrl="not a url" />);
    expect(screen.getByText("DEV")).toBeInTheDocument();
  });

  it("is not focusable and marks the floating variant", () => {
    const { container: plainContainer } = render(
      <DevBadge deploymentUrl="https://x.convex.cloud" />,
    );
    const plain = plainContainer.firstElementChild!;
    expect(plain).not.toHaveAttribute("tabindex");

    const { container: floatingContainer } = render(
      <DevBadge deploymentUrl="https://x.convex.cloud" floating />,
    );
    const floating = floatingContainer.firstElementChild!;
    expect(floating).not.toHaveAttribute("tabindex");
    expect(floating.className).not.toBe(plain.className);
  });
});
