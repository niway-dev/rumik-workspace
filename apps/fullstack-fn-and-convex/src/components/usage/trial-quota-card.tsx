import { convexQuery } from "@convex-dev/react-query";
import { useQuery } from "@tanstack/react-query";
import * as stylex from "@stylexjs/stylex";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { v5 } from "@rumik/tokens/v5.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";

import { safeWaitlistUrl } from "@/components/auth/invite-only-notice";
import { Muted, Section } from "@/components/page";
import { env } from "@/env/client";

const styles = stylex.create({
  list: { display: "flex", flexDirection: "column", gap: "10px" },
  row: { display: "flex", flexDirection: "column", gap: "4px" },
  head: {
    alignItems: "baseline",
    color: v5.ink,
    display: "flex",
    fontSize: typeScale.ui,
    justifyContent: "space-between",
  },
  figure: { color: v5.ink2, fontVariantNumeric: "tabular-nums" },
  bar: { blockSize: "6px", inlineSize: "100%" },
  barFull: { accentColor: v5.danger },
  link: { color: "inherit", textDecoration: "underline", textUnderlineOffset: "2px" },
});

type Meter = { used: number; limit: number | null };

/** The state of one meter: `full` is the cap, `near` is from 80% on. Pure, so the card and its test agree. */
export function meterLevel({ used, limit }: Meter): "ok" | "near" | "full" {
  if (limit === null) return "ok";
  if (limit <= 0 || used >= limit) return "full";
  return used / limit >= 0.8 ? "near" : "ok";
}

export type TrialQuotaCardProps = {
  usage: {
    workspaces: Meter;
    members: Meter;
    teams: Meter;
    issues: Meter;
    docs: Meter;
    allowAgentKeys: boolean;
  };
};

const ROWS = [
  ["workspaces", "Workspaces you own"],
  ["members", "Members and pending invitations"],
  ["teams", "Teams"],
  ["issues", "Issues created"],
  ["docs", "Docs created"],
] as const;

/** Settings → Usage & Quotas: how much of each plan limit this workspace has used. */
export function TrialQuotaCard({ usage }: TrialQuotaCardProps) {
  const proUrl = safeWaitlistUrl(env.VITE_WAITLIST_URL);
  const anyFull = ROWS.some(([key]) => meterLevel(usage[key]) === "full");
  return (
    <Section title="Plan limits">
      <div {...stylex.props(styles.list)}>
        {ROWS.map(([key, label]) => {
          const meter = usage[key];
          const level = meterLevel(meter);
          return (
            <div key={key} {...stylex.props(styles.row)} data-level={level}>
              <div {...stylex.props(styles.head)}>
                <span>{label}</span>
                <span {...stylex.props(styles.figure)}>
                  {meter.used.toLocaleString("en-US")}
                  {meter.limit === null
                    ? ", no limit"
                    : ` of ${meter.limit.toLocaleString("en-US")}`}
                </span>
              </div>
              {meter.limit !== null && (
                <progress
                  {...stylex.props(styles.bar, level === "full" && styles.barFull)}
                  aria-label={label}
                  value={Math.min(meter.used, meter.limit)}
                  max={Math.max(meter.limit, 1)}
                />
              )}
            </div>
          );
        })}
        <div {...stylex.props(styles.head)}>
          <span>Agent keys</span>
          <span {...stylex.props(styles.figure)}>
            {usage.allowAgentKeys ? "Included" : "With Rumik Cloud Pro"}
          </span>
        </div>
      </div>
      <Muted>
        {anyFull ? "A limit is reached: creating more of that kind is refused. " : ""}
        Archiving does not free quota. Reading, syncing and exporting never stop at a limit, so you
        can take every doc and issue with you at any time. Rumik Cloud Pro, in early access, has
        higher limits, and your own deployment has none.
        {proUrl === undefined ? null : (
          <>
            {" "}
            <a href={proUrl} rel="noopener noreferrer" {...stylex.props(styles.link)}>
              Ask for Rumik Cloud Pro
            </a>
          </>
        )}
      </Muted>
    </Section>
  );
}

/** The data side: shows nothing unless this deployment enforces the trial caps. */
export function TrialQuotaMeter({ workspaceId }: { workspaceId: string }) {
  const quota = useQuery(convexQuery(api.workspaces.getTrialQuotaUsage, { workspaceId }));
  if (quota.data === undefined || quota.data.enforced !== true) return null;
  return <TrialQuotaCard usage={quota.data.usage} />;
}
