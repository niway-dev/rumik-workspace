import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { v5 } from "@rumik/tokens/v5.stylex";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@rumik/web-ui";

import { Muted, Section } from "@/components/page";
import {
  formatBytes,
  quotaBanner,
  type MonthlyActorTotals,
  type QuotaSummary,
  type StorageUsageSummary,
  type UsageView,
} from "@/lib/usage/usage-model";
import {
  PRICES_CHECKED_DATE,
  PRICE_SOURCES,
  estimateCost,
  formatCostQuantity,
  formatUsd,
  type CostLine,
} from "@/lib/usage/usage-prices";

const styles = stylex.create({
  stack: { display: "flex", flexDirection: "column", gap: "12px" },
  notes: { display: "flex", flexDirection: "column", gap: "4px" },
  num: { fontVariantNumeric: "tabular-nums", textAlign: "right" },
  headNum: { textAlign: "right" },
  unmeasured: { color: v5.ink3, fontStyle: "italic" },
  totalRow: {
    borderTopColor: v5.line,
    borderTopStyle: "solid",
    borderTopWidth: "1px",
    fontWeight: 600,
  },
  link: {
    color: v5.ink,
    textDecoration: "underline",
    textUnderlineOffset: "2px",
  },
});

const count = (value: number) => value.toLocaleString("en-US");

export type UsageViewProps = {
  slug: string;
  quota: QuotaSummary | undefined;
  usage: UsageView;
  storage?: StorageUsageSummary;
};

function CostTable({
  lines,
  totalUsd,
  attachmentFiles,
}: {
  lines: CostLine[];
  totalUsd: number | null;
  attachmentFiles?: number;
}) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Resource</TableHead>
          <TableHead {...stylex.props(styles.headNum)}>Quantity</TableHead>
          <TableHead {...stylex.props(styles.headNum)}>Unit price</TableHead>
          <TableHead {...stylex.props(styles.headNum)}>Estimated cost</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {lines.map((line) => (
          <TableRow key={line.id}>
            <TableCell>{line.label}</TableCell>
            <TableCell {...stylex.props(styles.num, !line.measured && styles.unmeasured)}>
              {formatCostQuantity(
                line,
                attachmentFiles === undefined ? undefined : { attachmentFiles },
              )}
            </TableCell>
            <TableCell {...stylex.props(styles.num)}>{line.unitLabel}</TableCell>
            <TableCell {...stylex.props(styles.num, !line.measured && styles.unmeasured)}>
              {line.measured && line.estimatedCostUsd !== null
                ? formatUsd(line.estimatedCostUsd)
                : "Not measured"}
            </TableCell>
          </TableRow>
        ))}
        <TableRow {...stylex.props(styles.totalRow)}>
          <TableCell colSpan={3}>Estimated cost</TableCell>
          <TableCell {...stylex.props(styles.num, totalUsd === null && styles.unmeasured)}>
            {totalUsd === null ? "Not measured" : formatUsd(totalUsd)}
          </TableCell>
        </TableRow>
      </TableBody>
    </Table>
  );
}

function PricingDisclaimer({ extraNote }: { extraNote?: string }) {
  return (
    <div {...stylex.props(styles.notes)}>
      <Muted>
        Based on public{" "}
        <a
          href={PRICE_SOURCES.convex}
          target="_blank"
          rel="noopener noreferrer"
          {...stylex.props(styles.link)}
        >
          Convex
        </a>{" "}
        and{" "}
        <a
          href={PRICE_SOURCES.cloudflareR2}
          target="_blank"
          rel="noopener noreferrer"
          {...stylex.props(styles.link)}
        >
          Cloudflare
        </a>{" "}
        prices checked on {PRICES_CHECKED_DATE}, before included amounts, discounts and seats. Your
        real bill can differ.
      </Muted>
      <Muted>
        Not included in this estimate: each provider&apos;s included plan amounts, developer seats,
        R2 operations, and any resource marked &ldquo;Not measured&rdquo;. Byte quantities above use
        decimal units (1 GB = 1,000,000,000 bytes) to match provider billing. Cloudflare R2 Standard
        storage changes to $0.0185 / GB-month on 2027-01-01 for new subscriptions and 2027-03-15 for
        existing ones.
        {extraNote === undefined ? "" : ` ${extraNote}`}
      </Muted>
    </div>
  );
}

/**
 * Attachment storage from `workspaceStorage` alone, shown even when the metering Worker is not
 * configured on this deployment.
 */
export function AttachmentStorageSection({ storage }: { storage: StorageUsageSummary }) {
  const estimate = estimateCost({ r2StorageBytes: storage.bytes });
  const r2Lines = estimate.lines.filter((line) => line.id === "r2Storage");
  return (
    <Section title="Attachment storage">
      <Muted>
        Measured directly from this workspace&apos;s storage counter. Convex function calls, action
        compute, database storage, database bandwidth, Convex file storage and egress are not
        measured without usage metering.
      </Muted>
      <CostTable lines={r2Lines} totalUsd={estimate.totalUsd} attachmentFiles={storage.files} />
      <PricingDisclaimer />
    </Section>
  );
}

/** Settings → Usage & Quotas, rendered from data. The two usage blocks never share a number. */
export function UsageScreen({ slug, quota, usage, storage }: UsageViewProps) {
  const banner = quota === undefined ? null : quotaBanner(quota);
  const { estimated, reconciled } = usage;
  // Attachment storage comes once from `workspaceStorage` as R2 Standard storage; Convex file
  // storage is not measured in live telemetry and stays null ("Not measured"), never added twice.
  const liveEstimate = estimateCost({
    functionCalls: estimated.total.calls,
    actionGbSeconds: estimated.total.actionGbSeconds,
    databaseStorageBytes: null,
    databaseBandwidthBytes: estimated.total.dbReadBytes + estimated.total.dbWriteBytes,
    fileStorageBytes: null,
    egressBytes: estimated.total.egressBytes,
    r2StorageBytes: storage === undefined ? null : storage.bytes,
  });

  return (
    <>
      {banner !== null && (
        <div role="status" data-level={banner.level}>
          <Alert variant={banner.tone === "danger" ? "destructive" : "default"}>
            <AlertTitle>{banner.title}</AlertTitle>
            <AlertDescription>{banner.body}</AlertDescription>
          </Alert>
        </div>
      )}

      <Section title="Estimated cost">
        <Muted>
          Estimated from live telemetry ({estimated.from} to {estimated.to}) and current attachment
          storage.
        </Muted>
        <CostTable
          lines={liveEstimate.lines}
          totalUsd={liveEstimate.totalUsd}
          {...(storage === undefined ? {} : { attachmentFiles: storage.files })}
        />
        <PricingDisclaimer />
      </Section>

      <Section title="Live estimated usage">
        <Muted>
          {estimated.label}, {estimated.from} to {estimated.to}. An estimate from live telemetry
          (byte sizes in binary units, 1 KB = 1,024 B); the reconciled figures below replace it once
          the month closes.
        </Muted>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Who</TableHead>
              <TableHead {...stylex.props(styles.headNum)}>Calls</TableHead>
              <TableHead {...stylex.props(styles.headNum)}>Errors</TableHead>
              <TableHead {...stylex.props(styles.headNum)}>DB read</TableHead>
              <TableHead {...stylex.props(styles.headNum)}>DB written</TableHead>
              <TableHead {...stylex.props(styles.headNum)}>Egress</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {(
              [
                ["Humans", estimated.byActor.human],
                ["Agents", estimated.byActor.agent],
                ["System", estimated.byActor.system],
              ] as const
            ).map(([label, totals]) => (
              <TableRow key={label}>
                <TableCell>{label}</TableCell>
                <TableCell {...stylex.props(styles.num)}>{count(totals.calls)}</TableCell>
                <TableCell {...stylex.props(styles.num)}>{count(totals.errorCalls)}</TableCell>
                <TableCell {...stylex.props(styles.num)}>
                  {formatBytes(totals.dbReadBytes)}
                </TableCell>
                <TableCell {...stylex.props(styles.num)}>
                  {formatBytes(totals.dbWriteBytes)}
                </TableCell>
                <TableCell {...stylex.props(styles.num)}>
                  {formatBytes(totals.egressBytes)}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {estimated.days.length === 0 && <Muted>No usage recorded in this window yet.</Muted>}
      </Section>

      <Section title="Reconciled monthly invoices">
        <Muted>
          {reconciled.label}. Final figures taken from the Convex invoice of each closed month (byte
          sizes in binary units, 1 KB = 1,024 B).
        </Muted>
        {reconciled.months.length === 0 ? (
          <Muted>No month has been reconciled yet.</Muted>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Month</TableHead>
                <TableHead>Who</TableHead>
                <TableHead {...stylex.props(styles.headNum)}>Calls</TableHead>
                <TableHead {...stylex.props(styles.headNum)}>DB I/O</TableHead>
                <TableHead {...stylex.props(styles.headNum)}>DB storage</TableHead>
                <TableHead {...stylex.props(styles.headNum)}>File storage</TableHead>
                <TableHead {...stylex.props(styles.headNum)}>Egress</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {reconciled.months.flatMap((month) =>
                (
                  [
                    ["Humans", month.human],
                    ["Agents", month.agent],
                    ["System", month.system],
                  ] as [string, MonthlyActorTotals][]
                ).map(([label, totals]) => (
                  <TableRow key={`${month.month}-${label}`}>
                    <TableCell>{month.month}</TableCell>
                    <TableCell>{label}</TableCell>
                    <TableCell {...stylex.props(styles.num)}>{count(totals.calls)}</TableCell>
                    <TableCell {...stylex.props(styles.num)}>
                      {formatBytes(totals.dbIoBytes)}
                    </TableCell>
                    <TableCell {...stylex.props(styles.num)}>
                      {formatBytes(totals.dbStorageBytes)}
                    </TableCell>
                    <TableCell {...stylex.props(styles.num)}>
                      {formatBytes(totals.fileStorageBytes)}
                    </TableCell>
                    <TableCell {...stylex.props(styles.num)}>
                      {formatBytes(totals.egressBytes)}
                    </TableCell>
                  </TableRow>
                )),
              )}
            </TableBody>
          </Table>
        )}
      </Section>

      <Section title="Your data stays yours">
        <div {...stylex.props(styles.stack)}>
          <Muted>
            Reading, syncing and exporting never pause, whatever the usage tier. You can also move
            to your own self-hosted deployment and take every doc and issue with you.
          </Muted>
          <Link to="/w/$slug/docs" params={{ slug }} search={{ doc: undefined, tab: "editor" }}>
            Open the docs bank to export Markdown
          </Link>
        </div>
      </Section>
    </>
  );
}

/** The states around the screen: loading, not allowed, unavailable. */
export function UsageNotice({ kind }: { kind: "loading" | "forbidden" | "error" | "unavailable" }) {
  const copy = {
    loading: "Loading usage…",
    forbidden: "Only workspace owners and admins can see usage.",
    error: "Usage could not be loaded right now. Try again in a moment.",
    unavailable: "Usage metering is not set up on this deployment.",
  }[kind];
  return <Muted>{copy}</Muted>;
}
