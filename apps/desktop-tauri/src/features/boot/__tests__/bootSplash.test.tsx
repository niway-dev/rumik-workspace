import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { AppShellSkeleton, BootSplash } from "../boot-splash";

describe("BootSplash", () => {
  it("is the mark on its own, with no text and no spinner", () => {
    render(<BootSplash />);
    const splash = screen.getByRole("status", { name: "Opening Rumik" });
    expect(splash).toHaveAttribute("aria-busy", "true");
    expect(splash.querySelector("svg")).not.toBeNull();
    expect(splash.textContent).toBe("");
    expect(screen.queryByText(/Loading/)).not.toBeInTheDocument();
  });

  it("names what it waits for when given a status line", () => {
    render(<BootSplash status="Reaching swordfish-552…" />);
    expect(screen.getByText("Reaching swordfish-552…")).toBeInTheDocument();
  });
});

describe("AppShellSkeleton", () => {
  it("draws the shell geometry without any text", () => {
    render(<AppShellSkeleton />);
    const shell = document.querySelector('[data-boot="skeleton"]');
    expect(shell).not.toBeNull();
    expect(shell?.getAttribute("aria-busy")).toBe("true");
    expect(shell?.textContent).toBe("");
  });

  it("shows the status line when the wait lasts", () => {
    render(<AppShellSkeleton status="Reaching swordfish-552…" />);
    expect(screen.getByText("Reaching swordfish-552…")).toBeInTheDocument();
  });
});
