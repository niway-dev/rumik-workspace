import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { WorkspaceMark } from "../workspace-mark";

const ORIGIN = "https://happy-otter-123.convex.site";

describe("WorkspaceMark", () => {
  it("renders the uppercase initial when there is no logo", () => {
    const { container } = render(
      <WorkspaceMark name="acme workspace" logoUrl={null} deploymentOrigin={ORIGIN} />,
    );
    expect(screen.getByText("A")).toBeInTheDocument();
    expect(container.querySelector("img")).toBeNull();
  });

  it("never renders an img for a cross-origin logoUrl", () => {
    const { container } = render(
      <WorkspaceMark
        name="Acme"
        logoUrl="https://tracker.example/pixel.png"
        deploymentOrigin={ORIGIN}
      />,
    );
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByText("A")).toBeInTheDocument();
  });

  it("renders a same-origin logo and falls back to the initial on error", () => {
    const { container } = render(
      <WorkspaceMark name="acme" logoUrl="/brand/logo.png" deploymentOrigin={ORIGIN} size={52} />,
    );
    const img = container.querySelector("img");
    expect(img).not.toBeNull();
    expect(img).toHaveAttribute("src", `${ORIGIN}/brand/logo.png`);
    expect(img).toHaveAttribute("alt", "");
    fireEvent.error(img!);
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByText("A")).toBeInTheDocument();
  });

  it("uppercases the first unicode character", () => {
    render(<WorkspaceMark name="ñandú" logoUrl={null} deploymentOrigin={ORIGIN} />);
    expect(screen.getByText("Ñ")).toBeInTheDocument();
  });
});
