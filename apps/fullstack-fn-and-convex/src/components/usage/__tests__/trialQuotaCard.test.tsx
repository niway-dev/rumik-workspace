import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

let quotaResult: unknown = undefined;
vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({ data: quotaResult }),
}));
vi.mock("@convex-dev/react-query", () => ({
  convexQuery: (_ref: unknown, args: unknown) => ({ queryKey: ["trial", args] }),
}));

const mocks = vi.hoisted(() => ({
  env: { VITE_WAITLIST_URL: undefined as string | undefined },
}));
vi.mock("@/env/client", () => ({ env: mocks.env }));

import { meterLevel, TrialQuotaCard, TrialQuotaMeter } from "../trial-quota-card";

const usage = {
  workspaces: { used: 1, limit: 3 },
  members: { used: 4, limit: 5 },
  teams: { used: 1, limit: 2 },
  issues: { used: 250, limit: 250 },
  docs: { used: 0, limit: 100 },
  allowAgentKeys: false,
};

describe("meterLevel", () => {
  it("is ok below 80%, near from 80% and full at the cap", () => {
    expect(meterLevel({ used: 79, limit: 100 })).toBe("ok");
    expect(meterLevel({ used: 80, limit: 100 })).toBe("near");
    expect(meterLevel({ used: 100, limit: 100 })).toBe("full");
    expect(meterLevel({ used: 0, limit: 0 })).toBe("full");
  });
});

describe("TrialQuotaCard", () => {
  it("shows each meter as used of limit with its level", () => {
    render(<TrialQuotaCard usage={usage} />);
    expect(screen.getByText("1 of 3")).toBeInTheDocument();
    expect(screen.getByText("250 of 250")).toBeInTheDocument();
    expect(screen.getByRole("progressbar", { name: "Issues created" })).toHaveAttribute(
      "value",
      "250",
    );
    expect(screen.getByText("With Rumik Cloud Pro")).toBeInTheDocument();
    const level = (label: string) =>
      screen
        .getByRole("progressbar", { name: label })
        .closest("[data-level]")
        ?.getAttribute("data-level");
    expect(level("Issues created")).toBe("full");
    expect(level("Members and pending invitations")).toBe("near");
    expect(level("Docs created")).toBe("ok");
  });

  it("shows a meter with no limit as a plain count, never near or full", () => {
    render(<TrialQuotaCard usage={{ ...usage, members: { used: 40, limit: null } }} />);
    expect(screen.getByText("40, no limit")).toBeInTheDocument();
    expect(
      screen.queryByRole("progressbar", { name: "Members and pending invitations" }),
    ).not.toBeInTheDocument();
    expect(meterLevel({ used: 40, limit: null })).toBe("ok");
  });

  it("says archiving frees nothing while no limit is reached", () => {
    render(<TrialQuotaCard usage={{ ...usage, issues: { used: 10, limit: 250 } }} />);
    expect(screen.queryByText(/A limit is reached/)).not.toBeInTheDocument();
    expect(screen.getByText(/Archiving does not free quota/)).toBeInTheDocument();
  });

  it("says a limit is reached, and that reading and exporting still work", () => {
    render(<TrialQuotaCard usage={usage} />);
    expect(screen.getByText(/A limit is reached/)).toBeInTheDocument();
    expect(screen.getByText(/Archiving does not free quota/)).toBeInTheDocument();
    expect(screen.getByText(/Reading, syncing and exporting never stop/)).toBeInTheDocument();
  });

  it("links to the Pro request only when its address is an https URL", () => {
    const { rerender } = render(<TrialQuotaCard usage={usage} />);
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    mocks.env.VITE_WAITLIST_URL = "https://rumik.dev/early-access";
    rerender(<TrialQuotaCard usage={{ ...usage }} />);
    expect(screen.getByRole("link", { name: "Ask for Rumik Cloud Pro" })).toHaveAttribute(
      "href",
      "https://rumik.dev/early-access",
    );
    mocks.env.VITE_WAITLIST_URL = undefined;
  });

  it("allows agent keys when the override says so", () => {
    render(<TrialQuotaCard usage={{ ...usage, allowAgentKeys: true }} />);
    expect(screen.getByText("Included")).toBeInTheDocument();
  });
});

describe("TrialQuotaMeter", () => {
  it("renders nothing while loading or on a deployment that is not a trial", () => {
    quotaResult = undefined;
    const { container, rerender } = render(<TrialQuotaMeter workspaceId="w1" />);
    expect(container).toBeEmptyDOMElement();
    quotaResult = { enforced: false };
    rerender(<TrialQuotaMeter workspaceId="w1" />);
    expect(container).toBeEmptyDOMElement();
  });

  it("renders the card on a trial deployment", () => {
    quotaResult = { enforced: true, usage, limits: {} };
    render(<TrialQuotaMeter workspaceId="w1" />);
    expect(screen.getByText("Plan limits")).toBeInTheDocument();
  });
});
