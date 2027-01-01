import { fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: Record<string, unknown>) => options,
  Link: ({ children, to, ...rest }: { children?: ReactNode; to?: string }) => (
    <a href={to ?? "/"} {...rest}>
      {children}
    </a>
  ),
}));

import { PrivacyPolicyContent } from "../legal/privacy-content";
import { TermsOfServiceContent } from "../legal/terms-content";

beforeEach(() => {
  document.cookie = "rumik-theme=; Max-Age=0; Path=/";
  document.documentElement.classList.add("dark");
});

describe("Legal pages", () => {
  it("renders the Privacy Policy covering Rumik Cloud, Google OAuth data use, and AGPL self-hosting", () => {
    render(<PrivacyPolicyContent />);

    expect(screen.getByRole("heading", { level: 1, name: "Privacy Policy" })).toBeInTheDocument();
    expect(screen.getAllByText(/rumik\.dev/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Google OAuth/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/AGPL-3\.0/).length).toBeGreaterThan(0);
    expect(screen.getByText(/except for the parts its README lists/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Terms of Service" })).toHaveAttribute(
      "href",
      "/terms",
    );
    expect(screen.getByRole("link", { name: /Rumik home/i })).toHaveAttribute("href", "/");
  });

  it("renders the Terms of Service covering Rumik Cloud and the AGPL open-source core", () => {
    render(<TermsOfServiceContent />);

    expect(screen.getByRole("heading", { level: 1, name: "Terms of Service" })).toBeInTheDocument();
    expect(screen.getAllByText(/rumik\.dev/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/AGPL-3\.0/).length).toBeGreaterThan(0);
    expect(screen.getByText(/except for the parts its README lists/)).toBeInTheDocument();
    const privacyLinks = screen.getAllByRole("link", { name: "Privacy Policy" });
    expect(privacyLinks.length).toBeGreaterThan(0);
    for (const link of privacyLinks) {
      expect(link).toHaveAttribute("href", "/privacy");
    }
    expect(screen.getByRole("link", { name: /Rumik home/i })).toHaveAttribute("href", "/");
  });

  it("supports toggling Obsidian and Paper theme on legal pages", () => {
    render(<PrivacyPolicyContent />);

    const paperBtn = screen.getByRole("button", { name: "Paper" });
    fireEvent.click(paperBtn);
    expect(paperBtn).toHaveAttribute("aria-pressed", "true");
    expect(document.cookie).toContain("rumik-theme=light");
    expect(document.documentElement).not.toHaveClass("dark");
  });
});
