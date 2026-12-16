/**
 * The pure half of `POST /webhooks/github`: which deliveries are worth a database write. A skipped
 * delivery is answered `200` and never inserted into `externalEvents`, so a burst of
 * `pull_request.synchronize` (one per push) cannot grow the inbox.
 */

/** The cap on a webhook body; GitHub's own limit is 25 MB, a pull request payload is far smaller. */
export const MAX_WEBHOOK_BODY_BYTES = 5 * 1024 * 1024;

/** The inbox's processing lease: a `processing` row older than this is a crashed run. */
export const PROCESSING_LEASE_MS = 5 * 60_000;

export type WebhookClassification =
  | { ingest: false }
  | {
      ingest: true;
      event: string;
      action?: string;
      installationId?: string;
      repoExternalId?: string;
      prNumber?: number;
    };

const INSTALLATION_ACTIONS = new Set(["deleted", "suspend", "unsuspend"]);
const INSTALLATION_REPOSITORY_ACTIONS = new Set(["added", "removed"]);

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

/** A GitHub numeric id as the string the tables store; anything else is absent. */
const idOf = (value: unknown): string | undefined =>
  typeof value === "number" && Number.isSafeInteger(value) ? String(value) : undefined;

/**
 * Decides whether a verified delivery enters the inbox. Supported: `pull_request` (not
 * `synchronize`), `pull_request_review`, `installation` (`deleted`, `suspend`, `unsuspend`) and
 * `installation_repositories` (`added`, `removed`). The ids are read leniently: the processing step
 * re-reads GitHub, so a payload field is a routing hint, never a fact.
 */
export function classifyWebhook(event: string, payload: unknown): WebhookClassification {
  const body = asRecord(payload);
  if (body === undefined) return { ingest: false };
  const action = typeof body.action === "string" ? body.action : undefined;
  const supported =
    (event === "pull_request" && action !== "synchronize") ||
    event === "pull_request_review" ||
    (event === "installation" && action !== undefined && INSTALLATION_ACTIONS.has(action)) ||
    (event === "installation_repositories" &&
      action !== undefined &&
      INSTALLATION_REPOSITORY_ACTIONS.has(action));
  if (!supported) return { ingest: false };
  const installationId = idOf(asRecord(body.installation)?.id);
  const repoExternalId = idOf(asRecord(body.repository)?.id);
  const number = asRecord(body.pull_request)?.number;
  const prNumber = typeof number === "number" && Number.isSafeInteger(number) ? number : undefined;
  return {
    ingest: true,
    event,
    ...(action !== undefined && { action }),
    ...(installationId !== undefined && { installationId }),
    ...(repoExternalId !== undefined && { repoExternalId }),
    ...(prNumber !== undefined && { prNumber }),
  };
}

/** Is a `processing` row's lease still held at `now`? A row without a start time never is. */
export function leaseHeld(row: { status: string; processingStartedAt?: number }, now: number) {
  return (
    row.status === "processing" &&
    row.processingStartedAt !== undefined &&
    now - row.processingStartedAt < PROCESSING_LEASE_MS
  );
}
