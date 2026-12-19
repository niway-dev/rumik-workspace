import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { RumikMark } from "@rumik/web-ui";
import { LandingPage } from "../landing-page";

beforeEach(() => {
  window.localStorage.clear();
  document.documentElement.classList.add("dark");
  document.documentElement.classList.remove("paper");
});

describe("LandingPage", () => {
  it("renders the Rumik hero with Replay button and links auth CTAs to app.rumik.dev", () => {
    render(<LandingPage appUrl="https://app.rumik.dev" />);

    expect(
      screen.getByRole("heading", { level: 1, name: /every piece\s+in its place\./i }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Replay stone animation" })).toBeInTheDocument();
    expect(screen.queryByRole("slider")).not.toBeInTheDocument();
    expect(
      screen.getByText(/Your projects\. Your data\. Your infrastructure\./i),
    ).toBeInTheDocument();
    expect(screen.getByText(/10 humans \+ 40 AI agents = 0 seat fees/i)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Privacy Policy" })).toHaveAttribute(
      "href",
      "https://app.rumik.dev/privacy",
    );
    expect(screen.getByRole("link", { name: "Terms of Service" })).toHaveAttribute(
      "href",
      "https://app.rumik.dev/terms",
    );
    const selfHostCta = screen.getByRole("link", { name: /Fork & self-host on GitHub/i });
    expect(selfHostCta).toHaveAttribute("href", "https://github.com/niway-dev/rumik-workspace");
    expect(screen.queryByRole("link", { name: /Start with BYOC/i })).not.toBeInTheDocument();

    const signInLinks = screen.getAllByRole("link", { name: /sign in/i });
    expect(signInLinks.length).toBeGreaterThanOrEqual(2);
    for (const link of signInLinks) {
      expect(link).toHaveAttribute("href", "https://app.rumik.dev/auth/login");
    }

    expect(screen.getByRole("link", { name: "Docs" })).toHaveAttribute("href", "/docs/");
    const blogLinks = screen.getAllByRole("link", { name: "Blog" });
    expect(blogLinks.length).toBeGreaterThanOrEqual(2);
    for (const link of blogLinks) {
      expect(link).toHaveAttribute("href", "/blog/");
    }
  });

  it("does not remount the stone SVG when switching preview tabs or clicking cards", () => {
    const { container } = render(<LandingPage appUrl="https://app.rumik.dev" />);
    const figure = container.querySelector("figure");
    const svgBefore = figure?.querySelector("svg");
    expect(svgBefore).not.toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: /02.*Spec Editor/i }));
    expect(screen.getByText("~/rumik/specs/RMK-11-tiered-sync.md")).toBeInTheDocument();
    expect(figure?.querySelector("svg")).toBe(svgBefore);

    fireEvent.click(screen.getByRole("button", { name: "Replay stone animation" }));
    expect(figure?.querySelector("svg")).not.toBe(svgBefore);
  });

  it("resolves live drift before publishing in the Diff tab", () => {
    render(<LandingPage appUrl="https://app.rumik.dev" />);

    fireEvent.click(screen.getByRole("tab", { name: /03.*Diff & Publish/i }));
    const publishBtn = screen.getByRole("button", { name: /Publish 3 changes/i });
    expect(publishBtn).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: /Keep draft/i }));
    expect(publishBtn).toBeEnabled();

    fireEvent.click(publishBtn);
    expect(screen.getByText(/Published to team \(r6\)/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Reset demo/i }));
    expect(screen.getByText(/3 changes · only you/i)).toBeInTheDocument();
  });

  it("toggles Obsidian and Paper theme and exposes Sign In inside the mobile menu", () => {
    render(<LandingPage appUrl="https://app.rumik.dev" />);

    const paperBtn = screen.getByRole("button", { name: "Paper" });
    fireEvent.click(paperBtn);
    expect(paperBtn).toHaveAttribute("aria-pressed", "true");
    expect(document.documentElement.classList.contains("paper")).toBe(true);

    const menuBtn = screen.getByRole("button", { name: "Open menu" });
    expect(menuBtn).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(menuBtn);
    expect(screen.getByRole("button", { name: "Close menu" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    expect(screen.getAllByRole("link", { name: "Sign In" }).length).toBeGreaterThanOrEqual(2);
  });
});

describe("RumikMark", () => {
  it("renders all 9 Cusco stone pieces for both micro and display variants", () => {
    const { container: micro } = render(<RumikMark size={24} />);
    const { container: full } = render(<RumikMark size={64} />);

    expect(micro.querySelectorAll("path")).toHaveLength(9);
    expect(full.querySelectorAll("path")).toHaveLength(9);
    expect(micro.querySelector("path")?.getAttribute("d")).not.toBe(
      full.querySelector("path")?.getAttribute("d"),
    );
  });
});
