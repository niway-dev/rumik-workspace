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

export default crons;
