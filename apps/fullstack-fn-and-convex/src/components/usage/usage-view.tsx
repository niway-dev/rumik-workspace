import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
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
  type UsageView,
} from "@/lib/usage/usage-model";

const styles = stylex.create({
  stack: { display: "flex", flexDirection: "column", gap: "12px" },
  num: { fontVariantNumeric: "tabular-nums", textAlign: "right" },
});

const count = (value: number) => value.toLocaleString("en-US");

export type UsageViewProps = {
  slug: string;
  quota: QuotaSummary | undefined;
  usage: UsageView;
};

/** Settings → Usage & Quotas, rendered from data. The two usage blocks never share a number. */
export function UsageScreen({ slug, quota, usage }: UsageViewProps) {
  const banner = quota === undefined ? null : quotaBanner(quota);
  const { estimated, reconciled } = usage;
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

      <Section title="Live estimated usage">
        <Muted>
          {estimated.label}, {estimated.from} to {estimated.to}. An estimate from live telemetry;
          the reconciled figures below replace it once the month closes.
        </Muted>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Who</TableHead>
              <TableHead>Calls</TableHead>
              <TableHead>Errors</TableHead>
              <TableHead>DB read</TableHead>
              <TableHead>DB written</TableHead>
              <TableHead>Egress</TableHead>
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
          {reconciled.label}. Final figures taken from the Convex invoice of each closed month.
        </Muted>
        {reconciled.months.length === 0 ? (
          <Muted>No month has been reconciled yet.</Muted>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Month</TableHead>
                <TableHead>Who</TableHead>
                <TableHead>Calls</TableHead>
                <TableHead>DB I/O</TableHead>
                <TableHead>DB storage</TableHead>
                <TableHead>File storage</TableHead>
                <TableHead>Egress</TableHead>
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
