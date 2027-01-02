import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

// Recovery for the GitHub integration (Layer 9b.3). Every job is a clean no-op while no GitHub App
// is configured. A failed event retries by its own scheduled backoff (`markEventResult`), not here.
const crons = cronJobs();

crons.interval(
  "github: recover events stuck in processing",
  { minutes: 10 },
  internal.githubInternal.sweepStuckEvents,
);
crons.interval(
  "github: redeliver webhooks GitHub saw fail",
  { minutes: 15 },
  internal.githubActions.redeliverFailedDeliveries,
);
crons.daily(
  "github: re-read open pull requests",
  { hourUTC: 3, minuteUTC: 15 },
  internal.githubActions.refreshOpenPullRequests,
);
crons.daily(
  "github: prune old records",
  { hourUTC: 3, minuteUTC: 45 },
  internal.githubInternal.pruneOldRecords,
);

// Auth rate-limit buckets keyed by hashed client address: expired buckets are deleted daily.
crons.daily(
  "auth: prune expired rate-limit buckets",
  { hourUTC: 4, minuteUTC: 5 },
  internal.authRateLimit.pruneExpiredBuckets,
  {},
);

// Drafts published or discarded 7 days ago: their ops, safety versions and text in the feed
// (`draftRetention.ts`).
crons.daily(
  "drafts: delete what drafts closed 7 days ago still hold",
  { hourUTC: 4, minuteUTC: 25 },
  internal.draftRetention.pruneClosedDrafts,
  {},
);

// Security log events older than 400 days are deleted in resumable batches (`auditRetention.ts`).
crons.daily(
  "security log: delete events older than 400 days",
  { hourUTC: 4, minuteUTC: 55 },
  internal.auditRetention.pruneAuditEvents,
  {},
);

// See docs/features/data-export-and-deletion.md
crons.daily(
  "workspaces: purge those past their waiting period",
  { hourUTC: 5, minuteUTC: 25 },
  internal.workspaceDeletion.startDuePurges,
  {},
);

// See docs/features/data-export-and-deletion.md
crons.daily(
  "accounts: resume deletions that stopped",
  { hourUTC: 5, minuteUTC: 35 },
  internal.accountDeletion.resumeStopped,
  {},
);

// See docs/features/data-export-and-deletion.md
crons.daily(
  "imports: delete people kept for 12 months",
  { hourUTC: 5, minuteUTC: 45 },
  internal.importedPeopleRetention.pruneExpiredPeople,
  {},
);

// Items 30 days in the Trash are deleted for good (`trashRetention.ts`).
crons.daily(
  "trash: purge what was deleted 30 days ago",
  { hourUTC: 4, minuteUTC: 45 },
  internal.trashRetention.purgeExpiredTrash,
  {},
);

// Attachment garbage: pending uploads over 24 hours, orphaned images over 30 days and unreferenced
// files over 24 hours (`lib/attachmentGc.ts`).
crons.daily(
  "collect attachment garbage",
  { hourUTC: 3, minuteUTC: 17 },
  internal.attachments.collectGarbage,
  {},
);

// R2 objects that hold no row (a failed delete, a refused upload), listed under `files/`; skipped
// when R2 is not configured.
crons.daily(
  "sweep unreferenced R2 objects",
  { hourUTC: 3, minuteUTC: 47 },
  internal.attachments.sweepR2Objects,
  {},
);

// Sprint rollover (Layer 6): a sprint ends at midnight in its team's zone, which differs by team, so
// the job runs every hour and checks each due sprint against its own zone.
crons.hourly(
  "sprints: close sprints whose last day has passed",
  { minuteUTC: 5 },
  internal.sprints.closeDueSprints,
  {},
);

export default crons;
