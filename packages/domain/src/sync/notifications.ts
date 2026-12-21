// The closed contract of Inbox notifications, shared by the Convex schema, the replica hooks and
// the two apps: the kinds an event can record and the two Home/Inbox buckets.
export const NOTIFICATION_KINDS = [
  "assigned",
  "mentioned",
  "commented",
  "status_changed",
  "agent_lease",
] as const;

export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

export const NOTIFICATION_BUCKETS = ["waiting", "subscribed"] as const;

export type NotificationBucket = (typeof NOTIFICATION_BUCKETS)[number];
