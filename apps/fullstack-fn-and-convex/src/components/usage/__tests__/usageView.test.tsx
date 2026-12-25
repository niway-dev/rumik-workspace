import { render, screen, within } from "@testing-library/react";
import { expectNoAxeViolations } from "@rumik/web-ui/testing";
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

  it("prices attachments in File storage at $0.03 with no R2 line or Cloudflare link when store is convex", () => {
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
        storage={{ bytes: 100_000_000_000, files: 42, store: "convex" }}
      />,
    );
    const cost = section("Estimated cost");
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
      within(cost).getByRole("row", { name: /File storage.*100\.00 GB \(42 files\).*\$3\.00/ }),
    ).toBeInTheDocument();
    expect(
      within(cost).getByRole("row", { name: /Egress.*10\.00 GB.*\$1\.20/ }),
    ).toBeInTheDocument();
    expect(within(cost).queryByRole("row", { name: /R2/ })).not.toBeInTheDocument();
    const dbStorageCells = within(
      within(cost).getByRole("row", { name: /Database storage/ }),
    ).getAllByRole("cell");
    expect(dbStorageCells[1]).toHaveTextContent("Not measured");
    expect(dbStorageCells[3]).toHaveTextContent("Not measured");
    expect(
      within(cost).getByRole("row", { name: /^Estimated cost.*\$7\.50$/ }),
    ).toBeInTheDocument();
    expect(within(cost).queryByText(/you owe/i)).not.toBeInTheDocument();
    expect(within(cost).getByRole("link", { name: "Convex" })).toHaveAttribute(
      "href",
      "https://www.convex.dev/pricing",
    );
    expect(within(cost).queryByRole("link", { name: "Cloudflare" })).not.toBeInTheDocument();
    expect(within(cost).queryByText(/0\.0185/)).not.toBeInTheDocument();
    expect(within(cost).getByText(/uploads in progress/i)).toBeInTheDocument();
    expect(within(cost).getByText(/current store's rate/i)).toBeInTheDocument();
    expect(within(cost).getByText(/1,000,000,000 bytes/i)).toBeInTheDocument();
  });

  it("prices attachments in R2 at $0.015 and leaves Convex File storage Not measured when store is r2", () => {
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
        storage={{ bytes: 100_000_000_000, files: 42, store: "r2" }}
      />,
    );
    const cost = section("Estimated cost");
    expect(
      within(cost).getByRole("row", {
        name: /Attachment storage \(R2 Standard\).*100\.00 GB \(42 files\).*\$1\.50/,
      }),
    ).toBeInTheDocument();
    const fileStorageCells = within(
      within(cost).getByRole("row", { name: /File storage/ }),
    ).getAllByRole("cell");
    expect(fileStorageCells[1]).toHaveTextContent("Not measured");
    expect(fileStorageCells[3]).toHaveTextContent("Not measured");
    expect(
      within(cost).getByRole("row", { name: /^Estimated cost.*\$6\.00$/ }),
    ).toBeInTheDocument();
    expect(within(cost).getByRole("link", { name: "Convex" })).toHaveAttribute(
      "href",
      "https://www.convex.dev/pricing",
    );
    expect(within(cost).getByRole("link", { name: "Cloudflare" })).toHaveAttribute(
      "href",
      "https://developers.cloudflare.com/r2/pricing/",
    );
    expect(within(cost).getByText(/included.*developer seats.*R2 operations/i)).toBeInTheDocument();
    expect(within(cost).getByText(/0\.0185/)).toBeInTheDocument();
  });

  it("shows attachment quantity with Not measured cost when store is null", () => {
    render(
      <UsageScreen
        slug="acme"
        quota={undefined}
        usage={usage}
        storage={{ bytes: 20_000_000_000, files: 15, store: null }}
      />,
    );
    const cost = section("Estimated cost");
    const cells = within(
      within(cost).getByRole("row", { name: /Attachment storage/ }),
    ).getAllByRole("cell");
    expect(cells[1]).toHaveTextContent("20.00 GB (15 files)");
    expect(cells[2]).toHaveTextContent("Not measured");
    expect(cells[3]).toHaveTextContent("Not measured");
    expect(within(cost).queryByRole("link", { name: "Cloudflare" })).not.toBeInTheDocument();
  });

  it("shows one unmeasured attachment line when storage has not loaded yet", () => {
    render(<UsageScreen slug="acme" quota={undefined} usage={usage} />);
    const cost = section("Estimated cost");
    const cells = within(
      within(cost).getByRole("row", { name: /Attachment storage/ }),
    ).getAllByRole("cell");
    expect(cells[1]).toHaveTextContent("Not measured");
    expect(cells[3]).toHaveTextContent("Not measured");
    expect(within(cost).queryByRole("row", { name: /File storage/ })).not.toBeInTheDocument();
    expect(within(cost).queryByRole("row", { name: /R2/ })).not.toBeInTheDocument();
  });
});

describe("AttachmentStorageSection", () => {
  it("prices convex store in File storage at $0.03 without Cloudflare links or R2 notes", () => {
    render(
      <AttachmentStorageSection storage={{ bytes: 20_000_000_000, files: 15, store: "convex" }} />,
    );
    const box = section("Attachment storage");
    expect(
      within(box).getByRole("row", { name: /File storage.*20\.00 GB \(15 files\).*\$0\.60/ }),
    ).toBeInTheDocument();
    expect(within(box).getByRole("row", { name: /^Estimated cost.*\$0\.60$/ })).toBeInTheDocument();
    expect(within(box).getByRole("link", { name: "Convex" })).toHaveAttribute(
      "href",
      "https://www.convex.dev/pricing",
    );
    expect(within(box).queryByRole("link", { name: "Cloudflare" })).not.toBeInTheDocument();
    expect(within(box).getByText(/uploads in progress/i)).toBeInTheDocument();
  });

  it("prices r2 store at $0.015 with Cloudflare link when metering is not configured", () => {
    render(
      <AttachmentStorageSection storage={{ bytes: 20_000_000_000, files: 15, store: "r2" }} />,
    );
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

  it("shows quantity with Not measured cost when store is null", () => {
    render(
      <AttachmentStorageSection storage={{ bytes: 20_000_000_000, files: 15, store: null }} />,
    );
    const box = section("Attachment storage");
    const cells = within(within(box).getByRole("row", { name: /Attachment storage/ })).getAllByRole(
      "cell",
    );
    expect(cells[1]).toHaveTextContent("20.00 GB (15 files)");
    expect(cells[3]).toHaveTextContent("Not measured");
    expect(
      within(box).getByRole("row", { name: /^Estimated cost.*Not measured$/ }),
    ).toBeInTheDocument();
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
