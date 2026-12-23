import { render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import type { UsageView } from "@/lib/usage/usage-model";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children?: ReactNode }) => <a href="/docs">{children}</a>,
}));

import { AttachmentStorageSection, UsageNotice, UsageScreen } from "../usage-view";

const actor = (calls: number, over: Partial<UsageView["estimated"]["total"]> = {}) => ({
  calls,
  errorCalls: 1,
  dbReadBytes: 2048,
  dbWriteBytes: 0,
  egressBytes: 0,
  actionGbSeconds: 0,
  ...over,
});
const monthly = (
  calls: number,
  over: Partial<UsageView["reconciled"]["months"][number]["human"]> = {},
) => ({
  calls,
  dbIoBytes: 1024 * 1024,
  dbStorageBytes: 0,
  fileStorageBytes: 0,
  egressBytes: 0,
  actionGbSeconds: 0,
  ...over,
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

  it("renders estimated cost with unit prices, decimal GB note, sources, missing items, and Not measured for unknowns", () => {
    const richUsage: UsageView = {
      ...usage,
      estimated: {
        ...usage.estimated,
        total: actor(1_000_000, {
          dbReadBytes: 3_000_000_000,
          dbWriteBytes: 2_000_000_000,
          egressBytes: 10_000_000_000,
          actionGbSeconds: 3_600,
        }),
      },
    };
    render(
      <UsageScreen
        slug="acme"
        quota={undefined}
        usage={richUsage}
        storage={{ bytes: 100_000_000_000, files: 42 }}
      />,
    );
    const cost = section("Estimated cost");
    // Measured resources: 1M calls ($2.00) + 1 GB-h ($0.30) + 5 GB DB bandwidth ($1.00) + 10 GB egress ($1.20) + 100 GB R2 ($1.50) = $6.00
    expect(
      within(cost).getByRole("row", { name: /Function calls.*1,000,000.*\$2\.00/ }),
    ).toBeInTheDocument();
    expect(
      within(cost).getByRole("row", { name: /Action compute.*1\.00 GB-hours.*\$0\.30/ }),
    ).toBeInTheDocument();
    expect(
      within(cost).getByRole("row", { name: /Database bandwidth.*5\.00 GB.*\$1\.00/ }),
    ).toBeInTheDocument();
    expect(
      within(cost).getByRole("row", { name: /Egress.*10\.00 GB.*\$1\.20/ }),
    ).toBeInTheDocument();
    expect(
      within(cost).getByRole("row", {
        name: /Attachment storage \(R2 Standard\).*100\.00 GB \(42 files\).*\$1\.50/,
      }),
    ).toBeInTheDocument();
    // Unknown resources show "Not measured", never $0.
    const dbStorageCells = within(
      within(cost).getByRole("row", { name: /Database storage/ }),
    ).getAllByRole("cell");
    expect(dbStorageCells[1]).toHaveTextContent("Not measured");
    expect(dbStorageCells[3]).toHaveTextContent("Not measured");
    expect(dbStorageCells[3]).not.toHaveTextContent("$0");
    const fileStorageCells = within(
      within(cost).getByRole("row", { name: /File storage/ }),
    ).getAllByRole("cell");
    expect(fileStorageCells[1]).toHaveTextContent("Not measured");
    expect(fileStorageCells[3]).toHaveTextContent("Not measured");
    expect(fileStorageCells[3]).not.toHaveTextContent("$0");
    // Total row labeled "Estimated cost" (attachment storage counted once -> $6.00, not $7.50).
    expect(
      within(cost).getByRole("row", { name: /^Estimated cost.*\$6\.00$/ }),
    ).toBeInTheDocument();
    expect(within(cost).queryByText(/you owe/i)).not.toBeInTheDocument();
    // Disclaimer with checked date and links to both pricing pages.
    expect(within(cost).getByText(/checked on 2026-12-23/i)).toBeInTheDocument();
    expect(within(cost).getByRole("link", { name: "Convex" })).toHaveAttribute(
      "href",
      "https://www.convex.dev/pricing",
    );
    expect(within(cost).getByRole("link", { name: "Cloudflare" })).toHaveAttribute(
      "href",
      "https://developers.cloudflare.com/r2/pricing/",
    );
    // Mentions what is missing and decimal GB units.
    expect(within(cost).getByText(/included.*developer seats.*R2 operations/i)).toBeInTheDocument();
    expect(within(cost).getByText(/1,000,000,000 bytes/i)).toBeInTheDocument();
  });

  it("shows Not measured for attachment storage when storage usage is omitted", () => {
    render(<UsageScreen slug="acme" quota={undefined} usage={usage} />);
    const cost = section("Estimated cost");
    const r2Cells = within(
      within(cost).getByRole("row", { name: /Attachment storage/ }),
    ).getAllByRole("cell");
    expect(r2Cells[1]).toHaveTextContent("Not measured");
    expect(r2Cells[3]).toHaveTextContent("Not measured");
    expect(r2Cells[3]).not.toHaveTextContent("$0");
  });
});

describe("AttachmentStorageSection", () => {
  it("shows attachment storage and estimated cost even when metering is not configured", () => {
    render(<AttachmentStorageSection storage={{ bytes: 20_000_000_000, files: 15 }} />);
    const box = section("Attachment storage");
    expect(
      within(box).getByRole("row", {
        name: /Attachment storage \(R2 Standard\).*20\.00 GB \(15 files\).*\$0\.30/,
      }),
    ).toBeInTheDocument();
    expect(within(box).getByRole("row", { name: /^Estimated cost.*\$0\.30$/ })).toBeInTheDocument();
    expect(within(box).getByRole("link", { name: "Cloudflare" })).toHaveAttribute(
      "href",
      "https://developers.cloudflare.com/r2/pricing/",
    );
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
