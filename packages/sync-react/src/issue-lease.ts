import type { LocalRow } from "@rumik/domain/repositories";

/** What a screen needs of an `issueLease` replica row: the chip's data plus who delegated the run. */
export type IssueLeaseView = {
  agentName: string;
  expiresAt: number;
  runUrl?: string;
  onBehalfOfMemberId: string;
};

const isString = (value: unknown): value is string => typeof value === "string";

/**
 * The live leases of a scope's `issueLease` rows, by issue id. A row counts only while its
 * `holder` is set and `expiresAt` is after `now`: the server clears the holder at expiry, but a
 * replica that has not synced yet must not keep showing the chip (a skewed clock only changes when
 * it hides, never a server decision). `tokenHash` and `expireJobId` never reach the replica.
 */
export function leasesByIssue(
  rows: readonly LocalRow[] | undefined,
  now: number,
): Map<string, IssueLeaseView> {
  const out = new Map<string, IssueLeaseView>();
  for (const row of rows ?? []) {
    const { issueId, holder, archivedAt } = row.data as {
      issueId?: unknown;
      holder?: unknown;
      archivedAt?: unknown;
    };
    if (archivedAt !== undefined || !isString(issueId)) continue;
    if (typeof holder !== "object" || holder === null) continue;
    const { agentName, expiresAt, runUrl, onBehalfOfMemberId } = holder as Record<string, unknown>;
    if (!isString(agentName) || typeof expiresAt !== "number" || !(expiresAt > now)) continue;
    out.set(issueId, {
      agentName,
      expiresAt,
      onBehalfOfMemberId: isString(onBehalfOfMemberId) ? onBehalfOfMemberId : "",
      ...(isString(runUrl) ? { runUrl } : {}),
    });
  }
  return out;
}
