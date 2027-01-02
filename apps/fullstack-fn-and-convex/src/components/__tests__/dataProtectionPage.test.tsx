import { render, screen } from "@testing-library/react";
import type { ComponentType, ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: (path: string) => (options: Record<string, unknown>) => ({ path, ...options }),
  Link: ({ children, to, ...rest }: { children?: ReactNode; to?: string }) => (
    <a href={to ?? "/"} {...rest}>
      {children}
    </a>
  ),
}));

import { Route } from "../../routes/data-protection";
import { PrivacyPolicyContent } from "../legal/privacy-content";
import { TermsOfServiceContent } from "../legal/terms-content";

const route = Route as unknown as {
  path: string;
  component: ComponentType;
  head: () => { meta: { title?: string; content?: string }[] };
};

// Claims the page must not make: no certification is held, and no behaviour is absolute.
const BANNED = [
  /\bSOC\s*-?\s*2\b/i,
  /\bISO\b/i,
  /complian(t|ce)/i,
  /certif/i,
  /\baudit(ed|or|ors)\b/i,
  /end[\s-]*to[\s-]*end/i,
  /bank[\s-]*grade/i,
  /\balways\b/i,
  /\bnever\b/i,
  /\bcan\s?not\b/i,
  /\bcan['’]t\b/i,
  /guarantee/i,
  /\bsecure(ly)?\b/i,
  /\bfully\b/i,
];

/** Every text node apart, so two blocks do not merge into one word and hide a match. */
function textOf(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? "";
  return Array.from(node.childNodes, textOf).join(" ");
}

describe("Data protection page", () => {
  it("is served at /data-protection and renders with its limits", () => {
    render(<route.component />);

    expect(route.path).toBe("/data-protection");
    expect(
      screen.getByRole("heading", { level: 1, name: "How your data is protected" }),
    ).toBeInTheDocument();
    expect(screen.getAllByRole("heading", { level: 3, name: "Limits" })).toHaveLength(5);
    const privacyLinks = screen.getAllByRole("link", { name: "Privacy Policy" });
    expect(privacyLinks.map((link) => link.getAttribute("href"))).toEqual(["/privacy", "/privacy"]);
  });

  it.each([
    ["Privacy Policy", PrivacyPolicyContent],
    ["Terms of Service", TermsOfServiceContent],
  ])("is linked from the %s page", (_name, Page) => {
    render(<Page />);

    expect(screen.getByRole("link", { name: "Data Protection" })).toHaveAttribute(
      "href",
      "/data-protection",
    );
  });

  it("says in the privacy notice where an emailed invitation token goes", () => {
    const { container } = render(<PrivacyPolicyContent />);
    const text = (container.textContent ?? "").replace(/\s+/g, " ");

    expect(text).toContain("goes to our email provider");
    expect(text).toContain("the scheduled job that sends it holds the token");
  });

  it("makes no certification or absolute claim, in the page or its metadata", () => {
    const { container } = render(<route.component />);
    const metadata = route.head().meta.flatMap((tag) => [tag.title ?? "", tag.content ?? ""]);
    const text = [textOf(container), ...metadata].join(" ");

    expect(BANNED.filter((pattern) => pattern.test(text))).toEqual([]);
  });
});
