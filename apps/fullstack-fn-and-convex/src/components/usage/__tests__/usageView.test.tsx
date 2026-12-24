import { render, screen, within } from "@testing-library/react";
import { expectNoAxeViolations } from "@rumik/web-ui/testing";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import type { UsageView } from "@/lib/usage/usage-model";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children?: ReactNode }) => <a href="/docs">{children}</a>,
}));

import { UsageNotice, UsageScreen } from "../usage-view";

const actor = (calls: number) => ({
  calls,
  errorCalls: 1,
  dbReadBytes: 2048,
  dbWriteBytes: 0,
  egressBytes: 0,
});
const monthly = (calls: number) => ({
  calls,
  dbIoBytes: 1024 * 1024,
  dbStorageBytes: 0,
  fileStorageBytes: 0,
  egressBytes: 0,
});
const usage: UsageView = {
  estimated: {
    label: "Estimated usage (live telemetry)",
    from: "2026-12-01",
    to: "2026-12-10",
    total: actor(150),
    byActor: { human: actor(100), agent: actor(40), system: actor(10) },
    days: [{ day: "2026-12-10", humanCalls: 100, agentCalls: 40 }],
  },
  reconciled: {
    label: "Reconciled monthly usage (final)",
    months: [
      {
        month: "2026-11",
        human: monthly(9000),
        agent: monthly(1234),
        system: monthly(0),
      },
    ],
  },
};

const section = (title: string) =>
  screen.getByRole("heading", { name: title }).closest("section") as HTMLElement;

describe("UsageScreen (AC25)", () => {
  it("has no axe violations", async () => {
    render(<UsageScreen slug="acme" quota={undefined} usage={usage} />);
    await expectNoAxeViolations(document.body);
  });

  it("renders live estimated usage and reconciled invoices in separate sections", () => {
    render(<UsageScreen slug="acme" quota={undefined} usage={usage} />);
    const live = section("Live estimated usage");
    const reconciled = section("Reconciled monthly invoices");
    expect(live).not.toBe(reconciled);
    expect(within(live).getByText(/Estimated usage \(live telemetry\)/)).toBeInTheDocument();
    expect(within(reconciled).getByText(/Reconciled monthly usage \(final\)/)).toBeInTheDocument();
    // A reconciled figure never shows in the live block and the other way round.
    expect(within(live).queryByText("9,000")).not.toBeInTheDocument();
    expect(within(reconciled).queryByText("100")).not.toBeInTheDocument();
  });

  it("splits humans from agents in both blocks", () => {
    render(<UsageScreen slug="acme" quota={undefined} usage={usage} />);
    const live = section("Live estimated usage");
    expect(within(live).getByRole("row", { name: /Humans.*100/ })).toBeInTheDocument();
    expect(within(live).getByRole("row", { name: /Agents.*40/ })).toBeInTheDocument();
    const reconciled = section("Reconciled monthly invoices");
    expect(
      within(reconciled).getByRole("row", { name: /2026-11.*Humans.*9,000/ }),
    ).toBeInTheDocument();
    expect(
      within(reconciled).getByRole("row", { name: /2026-11.*Agents.*1,234/ }),
    ).toBeInTheDocument();
    // Resting storage is reconciled under the system actor; it must not vanish from the table.
    expect(within(reconciled).getByRole("row", { name: /2026-11.*System/ })).toBeInTheDocument();
  });

  it("shows no banner below 75%, and one banner per level above", () => {
    const { rerender } = render(
      <UsageScreen
        slug="acme"
        quota={{ enforced: true, tier: "normal", alertLevel: 0 }}
        usage={usage}
      />,
    );
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    for (const [level, tier, text] of [
      [75, "normal", /75% of the usage budget/],
      [90, "normal", /90% of the usage budget/],
      [100, "soft_cap", /agent writes are slowed/],
      [100, "hard_cap", /agent writes are paused/],
    ] as const) {
      rerender(
        <UsageScreen
          slug="acme"
          quota={{ enforced: true, tier, alertLevel: level }}
          usage={usage}
        />,
      );
      expect(screen.getByRole("status")).toHaveTextContent(text);
    }
  });

  it("shows no banner on a deployment that does not enforce degradation", () => {
    render(
      <UsageScreen
        slug="acme"
        quota={{ enforced: false, tier: "hard_cap", alertLevel: 100 }}
        usage={usage}
      />,
    );
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("offers the export link and says reads and exports never pause", () => {
    render(<UsageScreen slug="acme" quota={undefined} usage={usage} />);
    expect(screen.getByText(/never pause/i)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /export markdown/i })).toBeInTheDocument();
  });

  it("says so when nothing is reconciled yet", () => {
    render(
      <UsageScreen
        slug="acme"
        quota={undefined}
        usage={{ ...usage, reconciled: { ...usage.reconciled, months: [] } }}
      />,
    );
    expect(screen.getByText(/No month has been reconciled yet/)).toBeInTheDocument();
  });
});

describe("UsageNotice", () => {
  it("has copy for every state", () => {
    for (const [kind, text] of [
      ["loading", /Loading/],
      ["forbidden", /owners and admins/],
      ["error", /could not be loaded/],
      ["unavailable", /not set up/],
    ] as const) {
      const { unmount } = render(<UsageNotice kind={kind} />);
      expect(screen.getByText(text)).toBeInTheDocument();
      unmount();
    }
  });
});
